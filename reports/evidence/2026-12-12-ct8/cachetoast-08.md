# Cachetoast 08 — OMP slash input after the idle deadline

**Why this matters** — A slash command can skip Cachetoast's hold. Whether that starts a model turn depends on how OMP routes the input.

## December 12 result

**All five inputs were measured across two runs.** In OMP 19.1.1, `/hotkeys` opened **Keyboard Shortcuts** after the simulated deadline. Cachetoast returned `undefined`. No hold, receipt, or model turn followed in the three seconds after Enter. The next terminal stopped on possible login text before warmup and stayed closed. In [four independent loopback controls](cachetoast-08-controls.md), the skill, template and unknown slash input each reached `before_agent_start` and started one turn. Only plain text produced a hold and a receipt.

### First run

Offload job `019c8fd68fb1aedc401bdfd98f2bbca5` produced the following observations. A dash means unmeasured. The POST counts separate submitted turns from auxiliary composer predictions.

| Interactive input | Idle age / deadline (ms), policy | `before_agent_start` | Hold shown | New receipts | `agent_start` / `turn_start` / `agent_end` | Stub POSTs, turn / prediction |
| --- | --- | --- | --- | --- | --- | --- |
| Built-in `/hotkeys` | 360,340 / 240,000, `handoff` | 0 | No | 0 | 0 / 0 / 0 | 0 / 0 |
| Skill `/skill:ct8skill` | Stopped at startup | — | — | — | — | — |
| Template `/ct8template` | — | — | — | — | — | — |
| Unregistered `/ct8-unknown-08` | — | — | — | — | — | — |
| Normal control `CT8_CONTROL` | — | — | — | — | — | — |

The detector stripped terminal formatting and whitespace and matched `loginto` during the skill terminal's initial read. It terminated the process before sending any input. The retained label cannot distinguish a login request from a help hint. Static inspection of installed OMP strings in job `f4fe4e1566003fa016472e973892e6da` found multiple matches. The probe did not resume or answer the prompt.

## What the trace proves

- The built-in's warmup `CT8_PRIME` reached `before_agent_start`, `agent_start`, `turn_start`, and `agent_end` once each. It ended with `stop`. The stub saw one warmup POST and one auxiliary POST with `composer-prediction` in the last message. Both preceded the candidate measurement. This establishes that the observer and stub could detect a turn.
- At candidate input, the observer saw the exact text, source `interactive`, an idle client, activity ID 2 and 120 context tokens. It called `evaluate` with the session state, live context usage and `policyFor` before the adapter ran. The due result is an independent policy reading. The adapter skipped `UserPromptSubmit` because the input began with a slash. See `lib/policy.mjs:10–39`, `lib/omp-extension.mjs:15–19` and `lib/pi-extension.mjs:136–164`.
- This confirms the local built-in case in the scope of `README.md:86`. The December 11 matrix in `reports/evidence/cachetoast-08.md` on `8318b83` observed model turns for the other three slash routes and a hold for normal input. Those earlier observations remain separate. This run cannot confirm those four cases at the new base, actual cache expiry, billing, or other OMP modes.

## Method and execution record

The assignment is the cachetoast-08 row in fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`. The child checkout was clean at `225814efbc407c386d9c39fc59fc137eb695c5ed`, equal to fetched `origin/main`. The probe checked that its clean Offload checkout matched tree `a25c12eceffb6a8dfdeb8313e627f805d3ae345b` from that commit.

1. Use an empty temporary project, home, XDG directories, `PI_CODING_AGENT_DIR` and PTY per candidate. Start the installed binary with `--model ctstub/probe --no-session --no-extensions -e <probe.ts> --no-tools --no-rules --no-context-files --no-title --no-judge --no-spotlight --offline --no-lsp --motion none`. Enable skill commands and disable onboarding and update checks in the disposable profile. Load the copied production adapter through the observer. Forward events and the original return value. Check the selected model, resolved project path and absence of Orca environment variables before input.
2. Use a loopback OpenAI-compatible chat completion stub with synthetic credentials and streamed text, a stop delta and usage of 120 input and 4 output tokens. Install a synthetic skill and prompt template in the temporary profile. Set the project's minimum to 1 token, target to 250,000 and local OMP TTL to 5 minutes.
3. **Clock simulation.** After the completed warmup, require activity ID 2 from the deferred Stop and no existing receipts. Set only the temporary state's `lastActivity` to the current time minus 360,000 ms. Leave the system clock and timer alone. See `lib/pi-extension.mjs:166–189` and `lib/runtime.mjs:249–262`.
4. Type one candidate and press Enter. Count new events, POSTs and handoff files. Check the screen for the hold notice and shortcut panel. The harness checks the session key, pending marker and stored SHA-256 against a new receipt if present. See `lib/runtime.mjs:295–325`.

All jobs used Offload on Mac-Studio with two cores, `--no-local` and a 120-second command deadline. The matrix job measured 25,019,136 KiB available on the data volume before allocation, above 15 GiB. No `DEGRADED` lines appeared.

| Other Offload job | Result |
| --- | --- |
| `fc7dd084b3c98b17cb693f174eaf3263` | Fleet bundle v18 current, offline integrity only. |
| `741324348fefb33c9c2df126841b6b06` | Isolated worker lacked OMP on PATH. Subsequent jobs used `--operator` with a detached checkout. |
| `37e5f622ad9589038af77af4c3304520` | Clean tree and installed OMP 19.1.1 verified. |
| `9fd28a6570b03ceb2c93fe1b7dfc93e6` | No ready event within four seconds. No input sent. |
| `0c534d4d653cf5e86f6c1b3f82d5f8f0` | Project path string comparison failed before input. The matrix launch set the disposable working directory explicitly and verified resolved paths. |

The harness terminated and reaped the PTY processes, closed the loopback server and exited the temporary directory contexts on stop. The built-in directory removal check passed. The interrupted row exited before its post-removal check. No raw trace, profile, receipt or probe code was copied back. No orchestration delivery occurred in the probe. The primary working tree, owner settings and live Cachetoast state were outside the probe.

## Chain of Custody

- **Author** — Native Codex, `openai-codex/gpt-6.3-astra`, high, explicit executor launch.
- **Dispatcher** — Meta `run_737d1f1298c2` via Cachetoast Core Gen8 `run_6beb33ca4ed2` and `task_2520a9759b72`. Work-Orchestrator `orca_session_id:0fe1a400-1859-4604-b07e-e0638729ea2f`, task `task_70886cfe98ff`, dispatch `ctx_1994f5f36b06`.
- **Integration** — Native Codex `openai-codex/gpt-6.3-astra`, high. The author checked the measured row against the sanitized job output. The exact-commit Orca handoff records Stage 3, named reader, readability and changed-number checks.
