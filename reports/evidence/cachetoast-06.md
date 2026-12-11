# OMP interactive idle compaction evidence

**Why this matters** — A completed turn must give a persistent OMP session a new idle window. If compaction fails, Cachetoast must still be able to hold the next due prompt and save a handoff.

December 11, 2026. Cachetoast base `8318b83f0936fc6dd28dcebb66fa8690330fd68e` matched fetched `origin/main`. Assignment from Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-06`. The Offload fleet check reported “fleet bundle: current (v16, offline integrity only)” with no `DEGRADED` lines.

## Reproduction

1. Make a temporary Git project and an empty OMP home for each case. At the Cachetoast base, run `node bin/cachetoast.mjs init --repo "$PROJECT" --provider omp --omp-cache-ttl 5m --min-context-tokens 20 --target-tokens 100000`. The 5-minute TTL produces a 240-second timer. The low minimum and high target exercise the timer without triggering Cachetoast's immediate size-based compaction.
2. Set each temporary profile's OMP `config.yml` to `compaction: { enabled: false, idleEnabled: false, keepRecentTokens: 32 }`. Set `models.yml` to one `openai-completions` model, `ct-loopback/stub`, with a 32,768-token context, a 1,024-token output cap, a dummy API key, and a loopback base URL. Serve `POST /v1/chat/completions` with OpenAI chat SSE frames, a final usage frame reporting 1,200 prompt tokens and 12 completion tokens, and `[DONE]`. Return a short synthetic marker for each request. Track `session_before_compact` to identify the compaction request. OMP can send auxiliary requests during a turn, so an absolute HTTP request number is insufficient.
3. Launch `omp --model ct-loopback/stub --no-extensions -e /path/to/probe.ts -e .omp/extensions/cachetoast.ts --system-prompt 'Synthetic CT06 test only.'` from the project root on a PTY. Give the child a disposable `HOME` and `PI_CODING_AGENT_DIR` and no inherited account credentials or Orca variables. Set `OMP_SKIP_SETUP=1` to skip first-run onboarding in the disposable profile. The probe only reads and logs `isIdle()`, `hasPendingMessages()`, and `getContextUsage()` during `session_start`, `input`, `agent_start`, `agent_end`, `session_before_compact`, and `session_compact`. Sample again with a zero-delay timer from `agent_end` and record the assistant stop reason.
4. Send two distinct synthetic text prompts one at a time, waiting for each turn to finish. For each completed turn, read `.cachetoast/state/omp-*.json` for the activity ID, activity time, context size, and compaction status. Measure the elapsed time from the second activity timestamp to the next compaction attempt. Read the OMP transcript for a compaction entry and compare it with the stub's request count.
5. In the interruption case, pause the stub's compaction response and send Escape once the request reaches loopback. Read the compaction result, then send a synthetic fallback marker and check the PTY, saved handoff, agent event count, and request count. Record only synthetic markers, timings, event types, and state outcomes.

The Cachetoast timer and hooks come from `lib/omp-extension.mjs`, `lib/pi-extension.mjs`, `lib/idle.mjs`, and `lib/runtime.mjs`. The existing integration fixture at `test/integration.test.mjs:2011` drives a fake clock and supplies its own `ctx.compact` callback. The PTY procedure uses elapsed wall time and OMP's native `ctx.compact` implementation. The loopback endpoint supplies the model response and usage. OMP's pinned model and settings formats are documented in its [v19.1.1 model configuration](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/models.md) [v19.1.1 settings](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/settings.md), and [v19.1.1 environment variables](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/environment-variables.md).

An initial empty profile reached first-run setup and the probe ended before any model request. The measured launches used the documented setup setting with the local stub already configured. A separate Offload placement lacked OMP, so the measured launches used the worker that reported the exact version.

## Observed lifecycle

OMP reported `omp/19.1.1` on an Apple Silicon Offload worker. Node v26.12.1 ran the Cachetoast installer. OMP itself ran interactively under a PTY. In the completed-turn case, OMP reported busy at both `agent_start` events and idle with no pending messages at both `agent_end` events. Both assistant messages had stop reason `stop`.

| Turn | Context at `agent_end` | Probe's deferred idle sample after `agent_end` | Cachetoast Stop state after `agent_end` |
| --- | ---: | ---: | --- |
| 1 | 1,200 tokens | +7,012 ms, idle | +7,020 ms, activity 2 |
| 2 | 1,200 tokens | +265 ms, idle | +282 ms, activity 4 |

The deferred sample uses a zero-delay timer, which can run later under load. The measured `agent_end` callbacks already reported idle in this run. The fixture also covers the case where the callback starts busy and the deferred check sees idle.

The second Stop replaced the first activity window. Cachetoast wrote one `attempting` record for activity 4 at +247.756 seconds from the second Stop, 7.756 seconds after the 240-second deadline. OMP emitted `session_before_compact` at +249.694 seconds with `isIdle() = true`, no pending messages, and 1,200 context tokens. The loopback endpoint received traffic after that event. The 255-second observation window ended while Cachetoast still showed `attempting`, before a `session_compact` event or a terminal Cachetoast status. This proves a native OMP compaction attempt after the second idle window. Completion remains unverified for this case.

## Interrupted compaction and fallback

A fresh PTY reproduced the attempt on activity 4. The times below are relative to its second Stop.

| Elapsed | Observed evidence |
| ---: | --- |
| 240.029 s | Cachetoast recorded `attempting` once for activity 4. |
| 240.081 s | OMP emitted `session_before_compact` while idle, with no pending messages. |
| 240.108 s | The first post-event request reached loopback. The harness stalled the response and sent Escape. |
| 240.222 s | Cachetoast recorded `failed` with reason `Compaction cancelled`. The PTY showed the warning that the handoff remained available. |
| 240.377 s | Cachetoast held the next prompt and wrote one handoff containing `CT06 fallback marker`. OMP had two total `agent_start` events, and the loopback request count stayed at 17 when the fallback prompt was submitted. |

The cancellation came from OMP's native compaction path while local model traffic was in flight. OMP emitted no `session_compact` event in this case. This covers the interruption branch of the fallback. A separate pending-message skip and provider-side compaction remain outside this evidence. The probe recorded the fallback assertions before its five-second process teardown wait expired.

The Offload `npm pack --dry-run --json` check listed 18 package files and zero entries under `reports/`.

## Chain of Custody

- Author — `codex/openai-codex`, `gpt-6.2-sol`, medium, explicit launch as specified in the Orca dispatch.
- Dispatcher — Orca coordinator, task `task_682e2df9a3a5`, dispatch `ctx_3ed25a3df4b8`.
- Cross-family review, editorial review, and changed-number re-check — pending.
