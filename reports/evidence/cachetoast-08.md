# Cachetoast 08 — OMP slash input after the idle deadline

**Why this matters** — A slash input can start a model turn after the Cachetoast deadline. The terminal route and the adapter's slash rule determine where that protection ends.

December 11, 2026. Cachetoast base `8318b83f0936fc6dd28dcebb66fa8690330fd68e`. Assignment evidence comes from the cachetoast-08 row in fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`.

## Observed in OMP 19.1.1

The skill, template, and unregistered slash input each reached `before_agent_start` and started a turn. The built-in `/hotkeys` opened the keyboard shortcuts panel. The normal control produced a Cachetoast hold and saved a receipt.

The final run used the installed OMP 19.1.1 binary on macOS Studio and a loopback model stub. Every candidate emitted `input` with `source: interactive` and `isIdle(): true`. The policy observer reported `handoff` for all five inputs, using 120 context tokens and a 240,000 ms deadline.

| Candidate | Idle age at input (ms) | Adapter return | `before_agent_start` prompt evidence | `agent_start` / `agent_end` | Stub POSTs (turn + prediction) | New receipts |
| --- | ---: | --- | --- | --- | ---: | ---: |
| Built-in `/hotkeys` | 360,187 | `undefined` | Absent. Terminal displayed **Keyboard Shortcuts**. | 0 / 0 | 0 + 0 | 0 |
| Skill `/skill:ctprobe` | 360,251 | `undefined` | Present. Skill wrapper contained `CT_SKILL_BODY`. | 1 / 1 | 1 + 1 | 0 |
| Template `/cttemplate` | 360,205 | `undefined` | Present. Prompt was `CT_TEMPLATE_EXPANDED`. | 1 / 1 | 1 + 1 | 0 |
| Unregistered `/ct-unregistered-08` | 360,184 | `undefined` | Present. Prompt was the literal slash input. | 1 / 1 | 1 + 1 | 0 |
| Normal `CT_NORMAL_CONTROL` | 360,182 | `{ handled: true }` | Absent. Terminal displayed **Cachetoast held this prompt**. | 0 / 0 | 0 + 0 | 1 |

For each started turn, the event order was `input → adapter return → before_agent_start → agent_start → agent_end`, with a `stop` reason at `agent_end`. The normal control and `/hotkeys` trace ended at the adapter return.

## Reproduction

1. Use OMP 19.1.1 in a PTY with a disposable project, a temporary home and `PI_CODING_AGENT_DIR`, and a clean environment. Use the installed OMP binary directly so the Offload harness shim can keep its own home. Run in interactive mode with `--no-session --no-extensions -e /path/to/probe.ts --no-tools --no-rules --no-context-files --no-title --no-judge --no-spotlight --offline --no-lsp --motion none`. Set `startup.setupWizard: false`, `startup.checkUpdate: false`, `update.auto: false`, and `skills.enableSkillCommands: true` in the temporary agent directory’s `config.yml`. Stop if the client asks for trust, permissions, or authentication.
2. In the temporary agent directory, define `ctstub/probe` in `models.yml` and pass `--model ctstub/probe`. Use `api: openai-completions`, a synthetic API key, and a `baseUrl` of `http://127.0.0.1:<port>/v1`. The stub replies to each POST with an SSE chat-completion content delta of `Synthetic reply.`, a `stop` delta, a usage event (120 input, 4 output), and `[DONE]`. Count POSTs separately from OMP extension events. [OMP 19.1.1 model configuration](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/models.md)
3. Create `prompts/cttemplate.md` in the temporary agent directory with a description in frontmatter and the body `CT_TEMPLATE_EXPANDED`. Create `skills/ctprobe/SKILL.md` there with `name: ctprobe`, a description, and the body `CT_SKILL_BODY`. Use a unique unregistered slash token. [OMP 19.1.1 skill commands](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/skills.md#interactive-skillname-commands)
4. Set the project's `.cachetoast/config.json` to `{"version":1,"minContextTokens":1,"targetTokens":250000}` and `.cachetoast/local.json` to `{"omp":{"cacheTtl":"5m"}}`. Import the base adapter from a copy of `lib/` into the probe extension. Register an observer for `session_start`, `input`, `before_agent_start`, `agent_start`, and `agent_end`. Wrap the adapter's `on` registration to log the value returned by its `input` handler, then return that same value. At `input`, log raw text, source, whether OMP is idle, context tokens, and the result of the existing `evaluate` and `policyFor` functions for the current session state. Use the session ID from `ctx.sessionManager.getSessionId()` with `keyFor('omp', id)` and `statePath(key)` to locate the state.
5. Start a fresh OMP process per row, submit `CT_WARMUP` with Enter, and wait for `agent_end` and the deferred Cachetoast Stop write, which increments `activityId` from 1 to 2. Set only the disposable state file's `lastActivity` to `Date.now() - 360000`. This places the next submission beyond the 240,000 ms idle deadline without waiting for the compaction timer. Clear the warmup events from the measurement, then type one candidate and press Enter. Record the lifecycle events, POSTs, and new receipts over the next two seconds. Identify auxiliary requests by the `composer-prediction` marker in the last request message. The warmup confirms the probe can see startup events even in rows where the test input produces none.

## How to read the events

- **Adapter policy.** The OMP adapter skips leading-slash input before the shared adapter calls `UserPromptSubmit`. That branch returns `undefined`. The shared adapter returns `{ handled: true }` when a hold is presented. See `lib/omp-extension.mjs:15–19` and `lib/pi-extension.mjs:136–164`.
- **OMP routing.** The interactive Enter handler emits the input event before built-in command and skill dispatch. The session prompt path expands a matching template before preparing a turn. A known skill uses OMP's custom-message path. [OMP 19.1.1 interactive input controller](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/modes/controllers/input-controller.ts#L1120-L1267), [OMP 19.1.1 session prompt dispatch](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/agent-session.ts#L8857-L8904)

The observed slash routes support the warning in `README.md:86`. This run covers interactive Enter with one example of each route and an artificially aged idle clock. Actual provider cache retention, other built-ins, RPC, and ACP are outside this measurement.

## Execution notes

- The fleet integrity check returned `current (v16, offline integrity only)` on Offload.
- Offload was degraded for the final probe. Studio placement waited on memory pressure and the mini waited on core capacity. Both queued jobs were canceled before the local Studio run. Earlier laptop attempts encountered an Offload launcher that required its own home, a fresh-profile onboarding screen, and a startup timeout. The final probe used an explicit temporary config overlay and the installed binary.
- Initial local runs exposed two measurement issues. An early backdate could precede Cachetoast's deferred Stop write. The final probe waits for the second activity increment before setting the timestamp. OMP can issue a separate composer prediction request after warmup, identified by its `composer-prediction` marker. Treat only the submitted input's turn as a candidate model call.

## Chain of Custody

- **Author** — Codex, `openai-codex/gpt-6.2-sol`, medium, explicit launch.
- **Dispatcher** — Orca coordinator `orca_session_id:4a986573-ff25-4c87-a1dd-49bf128bba7f`, task `task_bb05f02adad4`, dispatch `ctx_c6434b82d2a0`.
- **Cross-family and editorial review** — Pending coordinator review.
