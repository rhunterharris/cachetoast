# OMP support: design note (phase 1)

**Why this matters:** Users want Cachetoast to protect OMP sessions as it protects Pi, Claude Code, and Codex. The Pi adapter does not work in OMP as it is now. This note gives the evidence and a smaller, correct scope.

Date: 2026-12-06. OMP version: `omp --version` → `omp/19.1.1`.

## Method

- OMP ships as a compiled Bun binary. No source checkout is on the test host. The OMP source text is embedded in the binary. Reproduce each OMP citation with `strings -n 6 <omp-binary> > omp.strings` and `grep -n '<pattern>' omp.strings`. Each citation names the `// packages/...` source marker above the snippet.
- Live probes: a synthetic git project in a temp directory, probe extensions that log events to a file, and `omp --mode rpc --no-ui --no-session --no-tools`. The probes used no real transcripts. I removed the temp directory after the probes.
- Orca env: I read only the env var NAMES of live Orca-launched processes. I did not read or print values.

## Verdict on the premise

The premise is partly flawed. Shrink the scope.

1. Correct: OMP does not load `.pi/extensions`. The Cachetoast install writes only `.pi/extensions/cachetoast.ts` (`lib/install.mjs:127`).
2. Flawed: "point OMP at the Pi adapter" is not enough. Under OMP the Pi adapter loads, but holds fail silently, idle compaction does not re-arm after a turn, and `/handoff` is replaced by an OMP built-in. Evidence is below.
3. Missing from the brief: OMP 19.1.1 has native idle compaction and cache warming. Native idle compaction runs only in interactive mode and is off by default.
4. Missing from the brief: Orca runs structured OMP sessions as `omp acp`. ACP mode never sends the `input` event, so no extension can hold a prompt there.

Phase 2 scope: add a separate `omp` provider for idle compaction and handoffs. Add Orca escalation with a prompt hold only for interactive (Orca terminal pane) and rpc sessions. ACP escalation needs a coordinator decision (Option A or B under "Orca wiring"). With Option A, brief goal 2 is not met for ACP sessions.

## Evidence

### 1. Extension discovery

| Claim | Proof |
|---|---|
| OMP native discovery reads `<cwd>/.omp` and the agent dir (default `~/.omp/agent`). It reads `extensions/` and the `extensions` array in `settings.json`. | `packages/coding-agent/src/discovery/builtin.ts`: `var Ya = "OMP"; var bc = "Native OMP configuration from ~/.omp and .omp/"`. `Su(f)` pushes `oG(f.cwd, Oy.projectDir)` (level `project`) and `oG(f.agentDir ?? we())` (level `user`). The loader does `jb(f, Yr.join(ce, "extensions"))` and reads `settings.json` → `xe?.extensions`. |
| Project discovery reads `cwd/.omp` only. It does not walk up to the repo root. It skips the project dir when cwd is home. | Same function: `Lt(f.cwd) === Lt(f.home) ? null : await oG(f.cwd, Oy.projectDir)`. |
| `PI_CODING_AGENT_DIR` replaces the user agent dir. It does not change the project dir. | `packages/utils/src/dirs.ts`: `K(undefined, process.env.PI_CODING_AGENT_DIR, X())`. `omp --help` env list: `PI_CODING_AGENT_DIR - Session storage directory (default: ~/.omp/agent)`. |
| `-e/--extension` and `--hook` load an explicit file. `--no-extensions` turns off discovery, but explicit `-e` files still load. | `omp --help`: `-e, --extension=<value> Load an extension file`; `--no-extensions Disable extension discovery (explicit -e paths still work)`. |
| OMP has no Pi discovery provider. Its providers are native OMP plus claude, claude-plugins, cline, agents, codex, cursor, gemini, opencode, github, vscode, and windsurf. | `packages/coding-agent/src/discovery/*.ts` provider ids: `"claude"`, `"claude-plugins"`, `"cline"`, `"agents"`, `"codex"`, `"cursor"`, `"gemini"`, `"opencode"`, `"github"`, `"vscode"`, `"windsurf"`. No `"pi"` id exists. |
| **Live: OMP does not load `.pi/extensions`. It loads `.omp/extensions`.** | Probe 1 put the same logger in `.omp/extensions/probe.ts` (tag `omp-dir`) and in `.pi/extensions/probe.ts` (tag `pi-dir`). Log: `["omp-dir","loaded",...]`, `["omp-dir","event",{"ev":"session_start",...}]`. The log has no `pi-dir` lines. |
| `~/.pi/agent/extensions`: not loaded. | Static only: the user dir is `agentDir`, default `~/.omp/agent` (rows above). I did not write probes into the real home dir. |
| **Live: the real Cachetoast stub loads from `.omp/extensions`.** | `cachetoast init --provider pi` in the temp project, then a copy of `.pi/extensions/cachetoast.ts` into `.omp/extensions/`. After one rpc prompt, `.cachetoast/state/pi-<hash>.json` existed with `"latestUser": "HOLD_OMP"`, `"guessedTtl": "5m"`. |

### 2. Pi adapter API compatibility under OMP

| `lib/pi-extension.mjs` use | OMP 19.1.1 | Result |
|---|---|---|
| `pi.on('input')` returns `{ action: 'handled' }` / `{ action: 'continue' }` (`:100`, `:110`, `:113`) | `packages/coding-agent/src/extensibility/extensions/runner.ts` `emitInput`: `if (h?.handled) return h; if (h?.text !== undefined) a = h.text;`. rpc caller: `if (P.handled) return "local";` | **Broken.** Live probe 1: a handler that returned `{handled:true}` stopped `HOLD_OMP` (no `agent_start`). A handler that returned `{action:'handled'}` did not stop `HOLD_PI`: `before_agent_start` and `agent_start` fired, and the model ran. |
| `event.streamingBehavior` skips steer and follow-up messages (`:100`) | Input event keys (live): `["type","text","images","source"]`. `source` is `"interactive"` or `"rpc"`. In `packages/coding-agent/src/modes/rpc/rpc-mode.ts`, steer and follow_up also pass through `emitInput` before `if (r.type === "steer")`. | **Gap.** The adapter cannot tell a steer from a new prompt. Use `ctx.isIdle()` as the guard. |
| `pi.on('agent_settled')` records Stop and re-arms idle compaction (`:119-131`) | Live probe 2, one full turn: `before_agent_start`, `agent_start`, `turn_end`, `agent_end`, `session_shutdown`. `agent_settled` did not fire. `session_settled` exists only as an rpc client event (`rpc-mode.ts`: `this.#r({ type: "session_settled" })`). It did not reach the extension. | **Broken.** Stop is never recorded and the idle compactor does not re-arm after a turn. Use `agent_end`. Check `ctx.isIdle()` after a tick or after `waitForIdle`. |
| `session_start`, `session_shutdown`, `agent_start`, `agent_end` | Live: all fire. `agent_end` carries `messages`. | OK. |
| `ctx.compact({ onComplete, onError })` (`:45`) | `packages/coding-agent/src/session/session-maintenance.ts`: `t?.onComplete?.(w)`, `t?.onError?.(O)`. ACP and rpc bind `compact: (i) => M7(t.session, i)` → `o.compact(undefined, opts)` (`acp-agent.ts`). | OK. As in Pi, compaction aborts a streaming turn (`await this.#e.abort({ ... preserveCompaction: true })`). The existing `isIdle` guard stays necessary. |
| `ctx.isIdle`, `ctx.hasPendingMessages`, `ctx.getContextUsage` | ACP binding: `isIdle: () => !t.session.isStreaming`, `hasPendingMessages: () => t.session.queuedMessageCount > 0`, `getContextUsage`. Live: `isIdle()` → `true` at `session_start`. | OK. |
| `ctx.sessionManager.getSessionId/getSessionName/getSessionFile` | Live: all `function`. | OK. |
| `manager.appendSessionInfo(name)` in `/handoff` setup (`:142`) | Live: `appendSessionInfo:undefined`; `setSessionName:function`. | **Broken.** Use `setSessionName`. |
| `pi.registerCommand('handoff')` (`:132`) | `runner.ts` `getRegisteredCommands`: `Extension command '${i.name}' from ${r.path} conflicts with built-in commands. Skipping.`. Live log: `Extension command 'handoff' from <tmp>/proj/.omp/extensions/cachetoast.ts conflicts with built-in commands. Skipping.`. OMP's built-in `/handoff`: "Generate a handoff summary in the background and compact in place". | **Broken.** The Pi hold notice says to run `/handoff` (`lib/runtime.mjs:152`). Under OMP, that runs OMP's native compaction, not the Cachetoast handoff. |
| `ctx.newSession({ parentSession, setup, withSession })` (`:140-148`) | ACP binding: `newSession: async (i) => { ... t.session.newSession({ parentSession: i?.parentSession }); if (l && i?.setup) await i.setup(...) }`. It ignores `withSession`. | Partial. ACP does not prefill the editor. Interactive mode is not probed. |
| `ctx.ui.notify/setStatus/setEditorText` | Live (rpc): all `function`. | OK. Visible output depends on the mode. |
| TTL guess (`:24-25`): Anthropic is `5m` unless `PI_CACHE_RETENTION=long` | `packages/ai/src/utils.ts` `Ea`: `PI_CACHE_RETENTION` accepts `long`/`short`/`none`. `packages/coding-agent/src/session/settings.ts` `providers.cacheRetention` default `"auto"`: "Anthropic OAuth subscriber sessions default to 1h, API keys use 5m". `packages/coding-agent/src/session/cache-warmer.ts` `hie`: `Ea(t?.cacheRetention, i ? "long" : "short")`. Live `ctx.model`: `{"provider":"anthropic","promptCache":{"short":300,"long":3600},"compat":{"long":true}}`. | **Wrong for subscription auth.** The live state recorded `guessedTtl: "5m"`, but with OAuth and `auto`, OMP writes 1h entries. Result: compaction runs at 4m, and prompts are held while the cache is still warm. |
| Session dir and settings paths | The Cachetoast Pi adapter reads no Pi paths. It uses only `ctx.sessionManager`. `grep -rn "\.pi/\|PI_CODING_AGENT_DIR" lib bin` shows only the install stub and comments. | No change. |

### 3. Native OMP idle features (overlap)

- `compaction.idleEnabled` (default `false`), `compaction.idleThresholdTokens` (default `200000`), `compaction.idleTimeoutSeconds` (default `300`; "with a 1-hour prompt cache, compaction instead runs just before the cache expires"). Source: `packages/coding-agent/src/session/settings.ts`.
- Runs only in interactive mode. `packages/coding-agent/src/session/idle-maintenance.ts` schedules `runIdleCompaction()`, and only `enableIdleMaintenance` turns it on. Callers are `packages/coding-agent/src/modes/interactive-mode.ts` and `thread/session-publisher.ts`. `grep -c IdleMaintenance` over the `acp-agent.ts` and `rpc-mode.ts` ranges → `0`, `0`.
- `providers.cacheWarming` default `"idle"`: "Refresh the last request's prompt-cache entry shortly before it expires … Also refresh 5-minute entries between runs while the expected savings stay above the cost floor". Source: `settings.ts`. I did not check which modes run the warmer.

Effect: in an interactive OMP session, native idle compaction can replace Cachetoast compaction. In ACP and rpc sessions, only an extension can compact while idle. Cache warming can keep a cache warm past the TTL that Cachetoast estimates. Cachetoast then holds a prompt that would hit a warm cache.

### 4. Orca wiring

- `lib/orca-signal.mjs:15`: the channel requires `ORCA_CLI_COMMAND` and `ORCA_AGENT_SESSION_ID`. `:64` and `:17-39`: the task and dispatch IDs come from the **prompt text** (the dispatch preamble `--task-id`/`--dispatch-id`, or a brief pointer `--dispatch`), not from env.
- The Claude and Codex CLI hook passes `env: process.env` (`bin/cachetoast.mjs:92-93`). The Pi adapter passes no `env` (`lib/pi-extension.mjs:36-40`), so `env` is `{}` and `hasOrcaChannel` is false.
- `lib/runtime.mjs:103`: `allowPrompt = ... && provider !== 'pi' && needsPromptDelivery(...)`. Pi is excluded by design.
- `lib/orca-signal.mjs:74`: the body label is `provider === 'claude' ? 'Claude Code' : 'Codex'`. Any other provider shows as "Codex".
- Live Orca-launched OMP process: argv `omp acp --plugin-dir <Orca.app>/…/native-chat-visuals --model anthropic/<model>`. Its cwd is the Orca worktree. Env names include `ORCA_AGENT_SESSION_ID`, `ORCA_CLI_COMMAND`, `ORCA_TERMINAL_HANDLE`, and `ORCA_STRUCTURED_SESSION`. These are the same names that the Claude and Codex paths read. Orca's own OMP extensions also read `ORCA_PANE_KEY` and `ORCA_OMP_PREFILL` for terminal panes (`~/.omp/agent/extensions/orca-prefill.ts`). So Orca also runs interactive OMP in terminal panes.
- ACP does not send `input`. `emitInput` has exactly two callers: `modes/controllers/input-controller.ts` (`"interactive"`) and `modes/rpc/rpc-mode.ts` (`"rpc"`). `acp-agent.ts` `prompt()` → `#ne` → `ine(...)` and has no `emitInput` or `hasHandlers` call.
- `before_agent_start` fires from the session prompt path (`session/agent-session.ts`) and carries `prompt`. Live: it fired in rpc. In ACP it is a static inference only, because the `ine` path was not traced. It cannot block. `emitBeforeAgentStart` returns only `{ messages, systemPrompt }`.

## Proposed design

### Install and detection (`lib/install.mjs`, `lib/runtime.mjs`)

1. Add provider `omp`. `runtime.mjs:11` `PROVIDERS = ['claude','codex','pi','omp']`. `runtime.mjs:12` `KEY_RE` adds `omp`. OMP state, keys, and receipts stay separate from Pi. This follows the CLAUDE.md rule to keep provider adapters separate.
2. Detection: `install.mjs:23-24` `detectProviders` finds `omp` on PATH or `~/.omp` with no logic change, because `inHome` uses `.${name}`. Update the comment at `:10`. Do not read `PI_CODING_AGENT_DIR`: the install is project-level.
3. Stub: in `install.mjs` after `:128`, if `providers.includes('omp')`, set `.omp/extensions/cachetoast.ts` → `export { default } from "../../.cachetoast/runtime/lib/omp-extension.mjs";`. Do not reuse the `.pi` stub. OMP does not load it, and the adapter differs.
4. `install.mjs:186` `update()` paths map: add `omp: '.omp/extensions/cachetoast.ts'`.
5. `install.mjs:130` README text and `bin/cachetoast.mjs` usage: add OMP, `--omp-cache-ttl`, `/cachetoast-handoff`, and "launch from the repo root".
6. `uninstall` needs no change, because it is manifest-driven.

### Adapter (`lib/omp-extension.mjs`)

Move the shared in-process logic out of `pi-extension.mjs` into a factory, for example `createInProcessAdapter({ provider, settleEvent, commandName, inputResult })`. Keep `pi-extension.mjs` behavior unchanged. The OMP adapter differs as follows:

- Return `{ handled: true }` from `input` to hold the prompt. Return `undefined` to continue.
- Skip the hook when `!ctx.isIdle()` because `streamingBehavior` is missing. Also skip `source === 'extension'`.
- Record Stop and arm or compact on `agent_end`. Run the existing `agent_settled` body after `setTimeout(0)` or `ctx.waitForIdle?.()`, and keep the `isIdle()` checks.
- Register `cachetoast-handoff`, not `handoff`. `runtime.mjs:146,152`: add an `omp` branch with `/cachetoast-handoff`. Use `manager.setSessionName?.(name)` in place of `appendSessionInfo`.
- TTL guess: use `PI_CACHE_RETENTION` when set. Otherwise, when `model.compat.supportsLongCacheRetention` is true and `model.promptCache.long` exists, guess `1h`; else guess `5m`. The `--omp-cache-ttl` override wins. Auth type (OAuth or API key) is not visible to the extension (unverified), so state this as a limit.
- Pass `env: process.env` to `handleHook`.
- Show non-block hook output. When `allowPrompt` is true, `handleHook` can return `promptContext(...)` (`hookSpecificOutput.additionalContext`): on the busy lock (`runtime.mjs:122`), and on a delivered hold or an unconfirmed Orca signal (`presentPublishedHold`, `runtime.mjs:177-178`). The Pi adapter acts only on `decision === 'block'` (`pi-extension.mjs:109`). Its `presentHold` treats every output as a hold and shows `out.reason` (`:102-106`), which is undefined for `promptContext`. Pi never reached this path because `allowPrompt` is always false for `pi`. The OMP adapter must branch: on `block`, hold; on `additionalContext`, `ctx.ui.notify(text, 'warning')` and continue.
- `/cachetoast-handoff [KEY]`: the Pi handler ignores its arguments and builds the handoff from the current session ID (`pi-extension.mjs:134-137`). The Orca flow runs the command in a **fresh** session with the held key, so the current session ID is wrong there. With a key, load by key (as `handoff --key`, which the Claude and Codex commands use). Without a key, use the current session. ACP binds `newSession` without `withSession` and has no editor prefill. To put the handoff prompt into the new ACP session, `pi.sendUserMessage` is a candidate (it is bound in ACP: `sendUserMessage: (i, l) => t.session.sendUserMessage(i, l)`), but it is not probed.
- In the ACP binding, `waitForIdle` and `newSession` exist only on the command context, not on the event context. In `agent_end`, use `setTimeout` and then `isIdle()`, not `ctx.waitForIdle`.

### Orca wiring

- `runtime.mjs:103`: allow `omp` (`provider !== 'pi'` stays, so `omp` qualifies).
- `orca-signal.mjs:74`: map labels `{ claude: 'Claude Code', codex: 'Codex', omp: 'OMP', pi: 'Pi' }`.
- `runtime.mjs` `blockPrompt` / `heldPromptOutput`: the OMP hold uses `ctx.ui.notify` + `setEditorText` (Pi path). The Orca "parked" notice must name `/cachetoast-handoff KEY`.
- Interactive and rpc OMP: the hold and the escalation work through `input`, as for Claude and Codex.
- ACP OMP (Orca structured sessions): no hold is possible. **Coordinator decision needed (A or B).**
  - Option A: no escalation in ACP. Rely on extension idle compaction. **With A, brief goal 2 is not met for ACP sessions.** Goal 2 is escalation "when compaction cannot run or is skipped". ACP is how Orca runs structured OMP sessions, so ACP is the case that motivated the brief.
  - Option B: in `before_agent_start`, parse and save the task and dispatch IDs from `event.prompt`. When idle compaction is skipped or fails, send a proactive advisory escalation from the idle timer. This meets goal 2 as advisory only: nothing is blocked, and the escalation has no held prompt, so the receipt semantics differ from Claude and Codex. B depends on `before_agent_start` firing in ACP. That is a static inference: `ine` was not traced, and it is not probed.
  - Option C (`ctx.abort()` inside `before_agent_start`) is not probed. Do not build on it.
  - Default if no decision: A for phase 2, with B as a follow-up item.

### Tests

- Unit: the OMP input result shape, the `agent_end` re-arm, the TTL guess matrix, the command name, the Orca label.
- Integration: `init --provider omp` writes `.omp/extensions/cachetoast.ts`. `update` and `uninstall` round-trip.
- Live, before any end-to-end claim (CLAUDE.md): one interactive OMP session with a synthetic project, an idle compaction, a hold, and `/cachetoast-handoff`. Use one Orca terminal-pane OMP session for the escalation.

## Boundary cases

| Case | Behavior |
|---|---|
| No `.omp` and no `~/.omp`, `omp` on PATH | Detected by PATH. The install creates `.omp/extensions/`. OMP loads it because the dir is not empty (`oG` checks the dir listing). |
| No `omp` on PATH, `~/.omp` present | Detected by home dir (same as Pi). |
| OMP started in a subdir or in `~` | The project extension does not load: discovery reads `cwd/.omp` only and skips cwd == home. `findRoot` would walk up, but the stub never loads. This is a support limit ("launch from the repo root"), as for the Claude plugin. |
| Both `.pi` and `.omp` installed | OMP loads only `.omp` (live). Pi loading `.omp` is not verified. Keys `pi-*` and `omp-*` are separate, so the state does not collide. |
| Repo also has `claude`/`codex` installed | OMP surfaces `.claude/commands/cachetoast-handoff.md` (`discovery/claude.ts`: `gi.join(f.cwd, Mk, "commands")`). It may surface `.agents/skills/cachetoast-handoff` (`discovery/agents.ts`). These load Claude or Codex handoffs, not OMP handoffs. OMP does not run `.claude/settings.json` hooks (`grep -c UserPromptSubmit omp.strings` → `0`), so the hooks do not fire twice. |
| `--no-extensions` | Cachetoast is off. Explicit `-e .omp/extensions/cachetoast.ts` still works. |
| `PI_CODING_AGENT_DIR` / `--profile` set | Only the user dir moves. The project install is not affected. |
| OMP without Orca env | `hasOrcaChannel` is false. The plain hold applies (notify + editor prefill). Sending the prompt again continues. |
| Orca env, prompt not an Orca prompt | `needsPromptDelivery` is false. The plain hold applies. |
| Orca send fails or times out | `signalOrcaHandoff` returns the reason (`orca-signal.mjs:89-95`), and `orcaSignalError` is saved. On Claude and Codex, the eligible prompt continues uncached with a notice. On OMP this is true only after the `additionalContext` adapter fix (see Adapter). The current Pi adapter would hold the prompt with an empty notice. Note: `execFileSync` (timeout 1500 ms) runs **in-process** in OMP, so it blocks the OMP event loop and UI for up to 1.5 s. Claude and Codex run it in a separate hook process. Accept this bound, or change to async `execFile` in the extension path. |
| ACP (Orca structured) session | No `input` → no hold and no escalation. Extension idle compaction still runs (`compact`, `isIdle`, and timers are bound in ACP). Native idle compaction does not run. |
| Native `compaction.idleEnabled: true` in interactive mode | Two compactors. The Cachetoast guard `isIdle()` + `compacting` does not see a native compaction. Proposed: in interactive mode, skip the Cachetoast idle compaction when native idle compaction is on, if the extension can read settings (unverified). Otherwise document "turn off one of them". |

## Support limits (proposed for README)

- OMP 19.1.1 only. Interactive and rpc modes get holds and Orca escalation. ACP mode gets idle compaction only.
- Launch OMP from the repo root.
- The TTL is guessed from the model. Subscription versus API-key auth is not visible. Use `--omp-cache-ttl` to set it.
- OMP cache warming can keep a cache warm past the guessed TTL. A held prompt may then have had a warm cache. Cachetoast gives no cache-hit guarantee.
- The handoff command is `/cachetoast-handoff`. OMP's built-in `/handoff` is a different feature (native compaction).

## Open risks

1. Not probed live: interactive mode, `withSession` in interactive `newSession`, and whether ACP sessions run project extension discovery for the session cwd. Static evidence: `acp-agent.ts` `newSession(t)` → `#c(P.resolve(t.cwd), ...)`.
2. `agent_end` timing: `isIdle()` can be false inside `agent_end`. The deferred check needs a live test.
3. TTL guess: auth type is not available to the extension. A wrong guess either holds too early (5m on OAuth) or misses a cold cache (1h on API key).
4. Double compaction with native idle compaction. The extension may not be able to read `compaction.idleEnabled`.
5. OMP API drift: OMP changes fast (19.x), and the `input` contract already differs from Pi. Pin the tested version in the behavior report.
6. A synchronous Orca send blocks the OMP UI for up to 1.5 s.
7. ACP escalation (Option B) has no held prompt, so its receipt semantics differ from Claude and Codex. This needs an Orca owner decision.

## Chain of Custody

- Author: Claude Code worker, model `claude-opus-5-5`, launch effort medium (`fleet_launch.py --task design`).
- Dispatcher: Orca coordinator, task `task_82c2bdbbf5e4`.
- Cross-Family Reviewer: pending (Stage 3, `@review-claude` per author family).
- Final `agy` Editorial Pass: pending.
