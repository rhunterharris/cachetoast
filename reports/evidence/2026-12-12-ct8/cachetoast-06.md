# Cachetoast 06 — Interactive OMP idle compaction, December 12, 2026

**Why this matters** — A second turn should give the session a full idle window. If the user cancels compaction, the next due prompt should still be recoverable.

**Both checks passed in OMP 19.1.1.** After two completed turns, Cachetoast attempted compaction once per session, just after the second 240-second deadline. OMP committed one native summary in the uninterrupted session. In the other session, Escape cancelled the attempt. Cachetoast held the next prompt and saved it without starting another turn.

Scope comes from fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-06`, and [the OMP timing question](../../../docs/omp-support-design.md#L143-L148). These are new measurements on Cachetoast `225814efbc407c386d9c39fc59fc137eb695c5ed`. The [December 11 probe](../cachetoast-06.md) ended its uninterrupted observation while the attempt was still in progress.

## Completed turns and deferred Stop

Both PTYs recorded `session_start` followed by two sequences of interactive `input`, `before_agent_start`, `agent_start` and `agent_end`. All four turns started busy. Each ended with the synthetic assistant marker and stop reason `stop`. At both `agent_end` and the observer's deferred sample, OMP reported idle, no pending messages and 1,200 context tokens. State still showed the submitted activity at both samples. The subsequent Stop advanced the activity and stored 1,200 tokens.

| Session | Turn | Activity at end → after Stop | Deferred sample after end | Stop timestamp after end |
| --- | ---: | --- | ---: | ---: |
| Uninterrupted | 1 | 1 → 2 | 5 ms | 8 ms |
| Uninterrupted | 2 | 3 → 4 | 2 ms | 3 ms |
| Interrupted | 1 | 1 → 2 | 2 ms | 7 ms |
| Interrupted | 2 | 3 → 4 | 2 ms | 3 ms |

The Stops were 6,736 ms apart in the uninterrupted session and 6,676 ms apart in the interrupted session. At 241,145 ms and 241,118 ms after each **first** Stop, respectively, both sessions showed activity 4, no compaction status and zero `session_before_compact` events. The first deadline passed without an attempt.

## The second idle window triggered one attempt

Times below are milliseconds from the **second** Stop in each PTY. Both `session_before_compact` events showed idle, no pending messages, 1,200 tokens and an `attempting` record for activity 4. Neither session emitted an automatic compaction start.

| Evidence | Uninterrupted | Interrupted |
| --- | ---: | ---: |
| Cachetoast recorded `attempting` | 240,004 | 240,006 |
| OMP emitted its only `session_before_compact` | 240,010 | 240,017 |
| Loopback POSTs after that event | 240,013 twice and 240,015 | 240,022 and 240,023 |
| Escape sent while the first response was stalled | — | 240,022 |
| OMP emitted `session_compact` | 240,017 | No event |
| Cachetoast recorded the outcome | 240,017 succeeded | 240,082 failed |
| End of observation | 246,194 | 247,461 |

**Completion.** OMP wrote one transcript compaction entry whose summary contained the stub's reply marker. Both `session_compact` and final Cachetoast state showed 226 tokens. The session made eight POSTs in total and wrote no held receipt. The three POSTs after the event occurred within one native attempt.

**Interruption.** Cachetoast recorded `Compaction cancelled` and the PTY warned that the handoff remained available. At +241,868 ms OMP saw the third interactive input. The PTY showed `Cachetoast held this prompt`. One handoff contained `CT6_FALLBACK`. State retained activity 4, 1,200 tokens, the failure and a receipt hash. The counts stayed at two agent starts, two agent ends and seven POSTs through the end of observation. No POST contained the fallback marker. The transcript contained zero compaction entries.

## How to reproduce

1. Use two fresh Git projects with separate PTYs, homes, agent directories, temporary files and XDG directories. Start from an allowlist of environment variables with no account credentials or Orca delivery variables. Run `node bin/cachetoast.mjs init --repo "$PROJECT" --provider omp --omp-cache-ttl 5m --min-context-tokens 20 --target-tokens 100000`. Compare the installed copies of `omp-extension`, `pi-extension`, `idle`, `policy` and `runtime` with their source bytes in `lib/`.
2. Set `compaction.enabled` and `compaction.idleEnabled` to false and `compaction.keepRecentTokens` to 32 in each disposable profile. Configure the profile before launch with the startup wizard and update checks off. Define `ct-loopback/stub` in `models.yml`, with `openai-completions`, a dummy key, 128,000 context tokens and a 1,024-token output limit. Serve SSE on `127.0.0.1` at `/v1/chat/completions`. Send a synthetic text delta, stop, usage (1,200 input and 12 output) and `[DONE]`.
3. Launch the installed OMP binary from the project in interactive mode with `--offline --model ct-loopback/stub --config "$PROFILE/config.yml" --no-extensions -e "$OBSERVER" -e .omp/extensions/cachetoast.ts --no-tools --no-rules --no-context-files --no-title --no-judge --no-spotlight --no-lsp --motion none` and a synthetic system prompt. Observe lifecycle events, a zero-delay sample after each `agent_end`, and file changes in `.cachetoast/state/`. Compare the stored `lastActivity` and `compaction.at` with event timestamps in milliseconds. The observer's deferred sample is separate from Cachetoast's own callback.
4. Send two distinct synthetic inputs with Enter. After the first Stop, wait about 6.5 seconds to send the second. Inspect state one second past the first deadline. Let the second deadline elapse. Use `session_before_compact` to mark subsequent HTTP traffic because OMP can issue auxiliary requests. In the interruption case, stall the first such POST and send Escape on the PTY. After failure, submit a third marker once and check the notice, receipt, turn count and loopback traffic.

## What the code establishes

- [OMP registration](../../../lib/omp-extension.mjs#L13-L20) selects deferred Stop. [The shared adapter](../../../lib/pi-extension.mjs#L131-L189) cancels the old timer, checks idle on the next timer callback, records Stop and arms again below the immediate target. [Prompt submission](../../../lib/runtime.mjs#L195-L201) and [Stop](../../../lib/runtime.mjs#L249-L257) each increment the activity ID.
- [The policy](../../../lib/policy.mjs#L10-L39) gives a 240,000 ms deadline for a 300,000 ms TTL. [The timer](../../../lib/idle.mjs#L6-L30) rechecks eligibility and activity, then [the state writer](../../../lib/runtime.mjs#L382-L394) rejects duplicate attempts for that activity. [The adapter](../../../lib/pi-extension.mjs#L70-L101) calls OMP's `ctx.compact` and handles its result. [The hold path](../../../lib/runtime.mjs#L288-L325) saves the pending prompt separately from any model summary.

## Limits and execution record

The prompts, model endpoint, replies and usage figures were synthetic. OMP supplied the events, idle checks, native `ctx.compact` and transcript. Cachetoast supplied the callbacks. The probe used no method stubs, clock changes or state edits. It counted attempts from the state and native events. The [integration fixture](../../../test/integration.test.mjs#L2019-L2039) substitutes the clock, `isIdle` and `compact`. Its busy-at-end transition did not occur here. This probe covers cancellation, leaving a busy or pending-message skip untested. It establishes no provider cache behavior, production summary quality, quota savings, handoff reload or orchestration delivery.

The clean child checkout matched fetched `origin/main` before execution. Both PTY jobs checked the same clean HEAD again and matched all five installed modules. All jobs used Offload on `Mac-Studio` with two cores, `--no-local` and a 60-second deadline for checks or eight minutes for PTYs. The operator lane supplied the installed binary in a separate Offload checkout. Node v26.12.1 ran the installer and Python 3.15.0 drove the PTYs. The initial Data volume check showed 27,273,412 KiB free. The PTY jobs each checked for more than 15 GiB before setup.

| Offload job | Result |
| --- | --- |
| `bec27399838fead124e8a709943263e5` | Fleet bundle current, v18 offline integrity only |
| `48702d57f272f4e3eb3544883a802c3a`, `348821ebcb82f489a69926478f98d66b` | Default worker lacked OMP on PATH. The first lookup exited 1 and the path check found no executable. |
| `326b025e5c60bf23187273ce82c2b86b` | Operator preflight confirmed the clean SHA and `omp/19.1.1` |
| `460e3421127e742bc4f0be0da4088149` | Uninterrupted PTY, 25,149,436 KiB free |
| `1508d303e63cdd55e10e95880fe3a191` | Interrupted PTY, 24,446,600 KiB free |
| `2fa1a0bb963d9a81ee8a44c78e91313a` | Recomputed both timing series and checked the reported offsets |

No `DEGRADED` line or trust, permission or authentication prompt appeared. After observation both clients required SIGKILL after a four-second SIGTERM grace period. The harness reaped both children, closed both servers and PTYs, and confirmed removal of both temporary trees. No raw transcripts, state, profiles or harness files were copied back. The primary checkout and its settings and Cachetoast files were outside the probe.

## Chain of Custody

- Author — Native Codex executor, `openai-codex/gpt-6.3-astra`, high effort, explicit dispatch.
- Dispatcher — Meta `run_737d1f1298c2` via Cachetoast Core Gen8 `run_6beb33ca4ed2` and `task_2520a9759b72`. Work-Orchestrator assignment `task_eeacc96a57e1`, dispatch `ctx_4d888c2f3355`.
- Cross-family reviewer — Stage 3 pending separately with the Work-Orchestrator. Model, effort and verdict pending.
- Editorial reviewer — Pending. Model, effort and verdict pending.
- Changed-number check — Author verified elapsed times in job `2fa1a0bb`. Independent re-check pending.
