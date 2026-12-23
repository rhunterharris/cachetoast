# Cachetoast

Cachetoast tries to compact **large, idle** Claude Code, Pi, and OMP sessions before their prompt cache expires. If compaction cannot run, it offers a handoff to a fresh session and holds the next interactive prompt once. Codex uses that handoff fallback.

Zero dependencies. No separate API keys or telemetry. Timers and handoffs run locally; native compaction uses your agent's model and normal billing. Node.js 22+, macOS/Linux.

Built by [R. Hunter Harris](https://huntersoftwareconsulting.com) at [Hunter Software Consulting](https://huntersoftwareconsulting.com), fractional product and technology leadership for B2B SaaS.

Watch my podcast, [Build & Break Through](https://www.youtube.com/@BuildandBreakThroughPodcast), and subscribe to my newsletter, [Don't SaaS Me](https://hunter-software-consulting.beehiiv.com/).

## Install

From the repo you want to protect:

```sh
npx cachetoast init
```

It installs for the agents you have (`--provider codex` to choose, `--dry-run` to preview). The runtime is copied into `.cachetoast/runtime`, so hooks never call npm or the network. Run `update` instead of `init` to refresh an existing install; it keeps your providers, policy, state, and handoffs. It also removes runtime files that older versions installed and this version no longer ships.

Then restart your agent.

- **Claude Code:** start from the repo root and trust the project. The repo-local `cachetoast-idle` plugin provides the timer; mods require terminal v2.1.287+ or desktop v2.1.286+. Check `/plugin` for loading errors. Older clients retain the handoff fallback.
- **Codex:** trust the project, run `codex` in the repo, and approve the hooks in `/hooks`. The Codex app skips unapproved hooks and can't approve them ([openai/codex#47283](https://github.com/openai/codex/issues/47283)).
- **Pi:** trust the project.
- **OMP:** launch from the repo root so OMP loads `.omp/extensions/cachetoast.ts`.
- **Antigravity CLI (`agy`):** launch from the repo root so `agy` loads `.agents/hooks.json`. See [Antigravity CLI support](#antigravity-cli-support).

## How it works

For sessions of at least 100k tokens (`--min-context-tokens`), Claude Code, Pi, and OMP schedule one native compaction attempt per idle period:

| Cache TTL | Compact after idle | Time before expiry |
| --- | --- | --- |
| 5 minutes | 4 minutes | 1 minute |
| 30 minutes | 25 minutes | 5 minutes |
| 1 hour | 55 minutes | 5 minutes |

New activity cancels the timer. Successful compaction avoids the handoff for that idle period and does not start another timer. If the agent closes or the computer sleeps past expiry, Cachetoast skips the cold compaction. Resuming while still warm can restore the remaining timer.

New installs set `CLAUDE_CODE_AUTO_COMPACT_WINDOW` to `400000` in `.claude/settings.json`. On a native 1M model, that means compaction at about 367k tokens, even when [Claude Code would default to 1M](https://code.claude.com/docs/en/model-config#sessions-that-run-past-400k-by-default): versions before 2.1.334, conversations resumed past 400k, scheduled tasks and self-hosted sessions. **The variable overrides `/autocompact`.** Cachetoast keeps lower limits, accepts a lower `--target-tokens` value and preserves managed caps on `update`. Uninstall restores the original setting.

A window is not a cache lifetime. Cachetoast discards old size and TTL evidence at a compaction boundary and waits for new usage.

Claude Code 2.1.299+ has its own [idle compaction](https://code.claude.com/docs/en/settings-reference#idlecompaction): terminal sessions on the 1h TTL, about 54 minutes idle, 200k tokens by default. Cachetoast lowers that minimum to match its own (`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`, 100k at least), so Claude usually compacts first and Cachetoast's timer covers what it skips: the 5m TTL, the desktop app and other clients, older versions, and `idleCompaction: false`. Either compaction prevents the hold.

If compaction failed, was skipped, or is unavailable, your next interactive prompt after the deadline is held once:

```text
Cachetoast held this prompt!

This ~180k-token session has been idle 55 min with a 1h cache TTL, so its prompt cache has likely expired and continuing would re-read it all as uncached input.
Send it again to continue here OR start a new session (not resume or fork) and run:
 /cachetoast-handoff claude-0123456789abcdef01234567
(The handoff includes your prompt.)
```

Send the prompt again to continue anyway. Or start a **fresh** session in the same repo and run the command from the notice: `/cachetoast-handoff KEY` in Claude Code and OMP, `$cachetoast-handoff KEY` in Codex. In Pi, `/handoff` opens the fresh session for you. The handoff is a local extract (requests, latest reply, compaction summary, Git status), not a model summary, and the new session is titled `CT - <subject>`.

When a handoff is due in hold mode in Claude Code, Codex, or interactive OMP, Cachetoast saves qualifying prompts and uses Orca’s CLI to send an escalation if `ORCA_CLI_COMMAND` and `ORCA_AGENT_SESSION_ID` are available. An Orca session or pane marker and a recognized dispatch preamble, brief pointer, mail reminder, or structured agent mail qualify the prompt. Dispatch recognition includes the lead text and paste wrapper Orca can send to an existing terminal.

Once Orca confirms the escalation, Cachetoast blocks the prompt before the model turn. The coordinator should start a fresh session in the same repo and run `/cachetoast-handoff KEY` in Claude Code or OMP, or `$cachetoast-handoff KEY` in Codex. Send the work again as a new dispatch to the fresh session. The receipt puts a recovery note before the prompt held by Cachetoast. Its completion command is history from the predecessor. The successor completes with the task and dispatch IDs from its own dispatch. The receipt and escalation list the old dispatch mailbox and any available brief and mail commands. For mail without a recipient address, Cachetoast uses the last dispatch or brief pointer from the same Orca session.

During an idle period, Cachetoast blocks repeats of a dispatch prompt, brief pointer, or mail whose message IDs all have confirmed escalations. The block points to an existing receipt. New mail IDs, mail without message IDs, and distinct dispatches get fresh receipts and escalations that include earlier receipt keys from the period. Each new receipt retains the full prompt when the escalation has to shorten it. A typed prompt can continue in the same idle period after an Orca block. A pane marker alone leaves the first interactive hold in place. Run the handoff command locally on the host where the session ran, not through a remote runner or container: Cachetoast handoffs are local state on that host. Once the session runs a prompt or response normally, `status` drops the old escalation error and receipt keys; that session's Orca receipts stay loadable for 24 hours and are deleted at its next normal activity after that. `status` reports a receipt it could not delete.

If the Orca CLI environment is missing, the session has no Orca coordinator, or the hook cannot confirm delivery, a qualifying prompt continues uncached with a handoff notice. The notice is model-visible in Claude Code and Codex. The notice and `status` show the reason when the hook cannot confirm a send. If Orca accepts a send and the hook cannot confirm it, both an uncached turn and a fresh session can result. Orca defines its own “handled” status.

Simultaneous submissions in one session wait for the current Cachetoast update. If the wait expires, qualifying prompts continue with a notice and interactive prompts can be sent again. If Cachetoast cannot verify the lock owner, it warns and lets the prompt continue. If a hook stops after saving a handoff but before completing its notice, `status` lists the saved key. The next hook can recover the notice or retry the Orca escalation. Cachetoast records Orca confirmation before presenting the notice. A crash before saving that confirmation can replay the escalation. CLI hooks record notice completion after Node finishes writing to stdout.

Small sessions are left alone, since a fresh session wouldn't be cheaper. Cachetoast also:

- **Targets 250k tokens** for Codex, Pi and OMP. Set `--target-tokens` (100k–250k) to choose a target for all installed agents, including Claude Code. Earlier limits stay in place.
- **Shows cache status in Pi's footer** (`cache warm 24m · 180k`, then `cache cold`).
- **Fails open:** if it errors, you see a warning and your prompt goes through.

## Cache TTL

The hold starts at the TTL minus up to 5 minutes (1h → 55 min, 30m → 25 min, 5m → 4 min).

- **Claude Code:** read from the session (1h on Pro/Max; 5m on API keys, cloud providers, or usage credits).
- **Codex:** 30m (GPT-5.6 and later). OpenAI's API now also offers `12h`, but Codex CLI 0.163 doesn't request it. A Codex lead has said signed-in Codex users keep their cache indefinitely; OpenAI hasn't documented this, so Cachetoast still assumes 30m. If you trust it, raise the TTL with `--codex-cache-ttl 12h` or `24h`.
- **Pi:** 5m for Claude models (1h with `PI_CACHE_RETENTION=long`), otherwise 30m.
- **OMP:** 1h when the model reports long retention support and a long prompt-cache TTL, otherwise 5m. `PI_CACHE_RETENTION=long` selects 1h. `short` and `none` use the 5m estimate. Cachetoast cannot distinguish subscriber auth from API-key auth.
- **Antigravity CLI:** no signal in its transcripts, so 30m is a guess. Use `--agy-cache-ttl` if your plan differs.

To override, run `init --pi-cache-ttl 1h` (or `--codex-cache-ttl`, `--claude-cache-ttl`, `--omp-cache-ttl`, `--agy-cache-ttl`; `5m`, `30m`, `1h`, `12h`, `24h`). That saves to `~/.config/cachetoast/config.json`; `.cachetoast/local.json` takes the same format per repo. A TTL reported by a Claude session always wins.

## OMP support

OMP 19.1.1 is the compatibility baseline. RPC mode has live probes for the extension input and lifecycle events. Interactive idle compaction, holds, handoffs, and Orca delivery are pending live verification. ACP mode, including structured Orca OMP sessions, has no input hook for prompt holds. It can still compact when idle. In ACP mode, all Cachetoast warnings go to the OMP log.

Cachetoast bypasses the hold for input beginning with `/`. OMP may still send slash-prefixed text to the model, including skill and prompt-template expansions or an unregistered `/path` prompt. Those prompts can run after the estimated cache expiry.

For a held prompt, start a fresh session in the same repo and run `/cachetoast-handoff KEY`. With the key omitted, the extension opens a fresh session using the current session’s context. OMP’s built-in `/handoff` summarizes and compacts the current session. In clients without an editor, retrieve the saved handoff from the repo root with `node .cachetoast/runtime/bin/cachetoast.mjs handoff --key KEY`.

OMP also has native idle compaction in interactive mode. Cachetoast does not read the effective `compaction.idleEnabled` setting, so both compactors can run if enabled. Use one idle compactor for that repo. OMP’s cache warming can refresh the cache past the estimated expiry. Cachetoast cannot guarantee cache hits. The Orca CLI send runs synchronously in OMP with a 1.5-second timeout. If delivery is unconfirmed, OMP continues the prompt and issues a warning through its extension UI.

## Commands

```sh
node .cachetoast/runtime/bin/cachetoast.mjs status              # sessions, sizes, TTLs, policy
node .cachetoast/runtime/bin/cachetoast.mjs handoff --key KEY   # print a saved handoff (or --provider claude for the latest)
node .cachetoast/runtime/bin/cachetoast.mjs uninstall           # restore original files
```

## Antigravity CLI support

`init` adds a `cachetoast` group to `.agents/hooks.json` (your other groups are kept) and shares the `cachetoast-handoff` skill with Codex. The hook reads the transcript `agy` writes: context is `input_tokens + cache_read_tokens + output_tokens` of the latest response, and a `CHECKPOINT` resets it.

- **Advice, not a hold.** `PreInvocation` runs before every model call; Cachetoast acts only on the first call of a turn. When the cache is cold and the session is large, it saves a handoff and injects a notice. The prompt still runs. To end the turn instead (you then send it again), set `"agy": {"hold": "terminate"}` in `.cachetoast/config.json`. Unattended settings (below) turn that back into advice.
- **One server, many workspaces.** `agy` runs the hooks of every loaded workspace for every agent, so the hook acts only when the payload's `cwd` is inside the repo that installed it (compared as real paths, by component). A nested install serves its own directory.
- **Failures never block.** The hook prints only the keys `agy` accepts and reports problems on stderr.

## Unattended runs

**For `codex exec`, including `codex exec resume`, set `CACHETOAST_UNATTENDED=1`.** The [Codex prompt hook](https://developers.openai.com/codex/hooks#userpromptsubmit) has no documented field that distinguishes `exec` from an interactive session. Without the opt-in, a cold prompt can be held and the job can end without running it.

Claude Code hooks automatically use advice instead of a hold when they receive `CLAUDE_CODE_ENTRYPOINT` set to `sdk-cli`, `sdk-ts` or `sdk-py`, or `CLAUDE_CODE_SESSION_ATTENDED=0`. If your runner does not pass these signals, set `CACHETOAST_UNATTENDED=1`.

| Setting | Effect |
| --- | --- |
| `CACHETOAST_UNATTENDED=1` | `advisory`: the prompt runs, Cachetoast saves the handoff, and a notice says so. |
| `CACHETOAST_HEADLESS=hold\|advisory\|off` | Chooses the mode directly. `off` lets the prompt run with no notice and no receipt. |
| `"headless": "advisory"` in `.cachetoast/config.json` | The repo's fallback when neither variable is set. Default is `hold`. |

Pi and OMP inputs marked `rpc` or running without a UI automatically use advice instead of a hold, even when `hold` is configured. `CACHETOAST_UNATTENDED=1` has the same effect. `off` stays silent. With no UI, `before_agent_start` delivers the advisory once to the next turn, and Cachetoast writes it to stderr. Only hold mode sends blocking Orca escalations.

## Where state lives

By default, session state and handoffs are in `.cachetoast/state/` and `.cachetoast/handoffs/` inside the repo (gitignored). Runners that refuse ignored files in a worktree, or that do not carry them across a checkpoint, can keep them elsewhere: set `"storage": "external"` in `.cachetoast/config.json` (`init --storage external`), or set `CACHETOAST_STATE_DIR`. External state is one private directory per clone outside every worktree: `$CACHETOAST_STATE_DIR/<clone id>` (when `CACHETOAST_STATE_DIR` is set to an absolute base directory), else `$XDG_STATE_HOME/cachetoast/<clone id>` (or `~/.local/state/cachetoast/<clone id>`), shared by the clone's linked worktrees.

- `handoff --provider P` returns the latest handoff written from the current worktree, excluding rolling checkpoints. It uses the recorded hold time, so copying files out of order does not change the selection. If no matching receipt has a usable hold time, it uses file modification times. `handoff --key KEY` finds any handoff or checkpoint in the clone, including one from a worktree that is gone.
- A runner that parks after 10 minutes needs to opt in to `"storage": "external"` and use advisory mode to get a pre-park checkpoint. Each completed turn saves one rolling checkpoint per session at `Stop`, separately from cold-prompt receipts, even for small sessions. The runner can exit before the 25- or 55-minute timer without losing the handoff. The checkpoint needs no model or Git call and does not change cache deadlines. It contains conversation excerpts, not uncommitted files.
- From a surviving worktree of the same clone on the same host, run `status`, find the session by its source worktree, then use `handoff --key KEY` with its `checkpointKey`. The receiving worktree needs the same external storage settings.
- `uninstall` leaves the shared directory alone, since sibling worktrees may still use it. Pass `--purge-state` to delete it.

## What to commit

Commit `.cachetoast/runtime`, `.cachetoast/config.json`, and the agent settings, hooks, handoff command or skill, and `.claude/skills/cachetoast-idle` plugin. These use repo-relative paths and need no launchd, cron, or global service. `local.json`, `state/`, `handoffs/`, and `manifest.json` are gitignored; handoffs contain conversation excerpts.

`init`, `update`, and `uninstall` keep other tools' hooks and settings in `.claude/settings.json` and `.codex/hooks.json`. They stop if either file has invalid JSON, if a recognizable Cachetoast hook was edited, or if another managed file changed, such as a runtime file or handoff command. `update` reinstalls missing hooks and rejects edits to the Claude compaction values it manages. `uninstall` preserves edited compaction values with a warning, restores the remaining prior settings, and removes local state.

`update` and `uninstall` preserve unrelated settings in `.codex/config.toml` and unrelated patterns in `.gitignore`. They stop if a managed Codex compaction assignment or Cachetoast ignore entry changed. Uninstall restores the original assignments and removes only the ignore entries Cachetoast added. Older manifests can accept unrelated edits when Cachetoast can verify the original installed entries against the stored file hash.

### Migrate a checkout with untracked Claude settings

If your checkout has a Cachetoast-generated `.claude/settings.json` and `origin/main` now tracks that file, run these commands from the repo root. Choose a different backup name if the one shown already exists.

```sh
git fetch origin
mv .claude/settings.json .claude/settings.json.cachetoast-backup
git merge --ff-only origin/main
node bin/cachetoast.mjs update
git status --short
node .cachetoast/runtime/bin/cachetoast.mjs update
```

The first `update` uses the updated source CLI in the Cachetoast checkout. In another repo, use `npx cachetoast@latest update` once a release includes this change. The manifest updates automatically. Check the Git status for the merged settings and review your backup for any local additions you want to keep. The second `update` reports `up to date`.

## Limits

- Savings come mostly from Claude Code quota: its large contexts are rewritten to cache at 2× the input price after a miss. Codex and Pi misses cost less.
- Mobile and remote clients may not show the notice clearly, and can't start a fresh local session to run the handoff. Send the prompt again to continue, or run the handoff later from the CLI or desktop app.
- Expiry is estimated from a local clock; Cachetoast can't see the provider's cache.
- Timers require the agent to remain running and awake. Starting a compaction before expiry does not guarantee completion or a cache hit. A failed attempt keeps the handoff available.
- Codex exposes compaction to an owning app-server connection, but its repo hooks cannot portably reach an arbitrary open session. Codex gets the native context ceiling and handoff guard, without a proactive timer.
- No hold if hooks are disabled, untrusted, or time out.
- Claude plugin statically validated with Claude Code 2.1.292; adapter behavior tested with synthetic sessions. Claude's native idle compaction is read from its transcript summary; no live run confirmed it. No paid live-compaction experiment was run. Other integration baselines: Codex CLI 0.163.0 and Pi 0.85.1. Research: [docs/research.md](docs/research.md).

## Develop

```sh
npm test && npm run demo
```

## License

[MIT](LICENSE) © 2026 R. Hunter Harris, Hunter Software Consulting. Inspired in part by [Antiburn](https://github.com/antiburn/antiburn); no Antiburn code is included.
