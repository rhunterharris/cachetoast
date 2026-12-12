# Cachetoast in a stock Orca OMP pane

**Why this matters** — A local Cachetoast hold and a delivered Orca escalation can both stop the next model turn. The coordinator can recover the work from its inbox only when delivery succeeds.

**Result** — Stock OMP held the original Orca prompt locally, saved the handoff and stopped the model turn before Cachetoast reached the Orca CLI. The separate raw CLI control delivered an escalation with the bare terminal handle.

## Scope

- Tested Cachetoast 0.1.2 at `9c65b903160ad4456460fe823442c4cb4fcd714d`, OMP 19.1.1, Orca 1.4.291, and Node.js v26.12.1 on macOS on December 11, 2026 (Eastern time). The installed Cachetoast OMP adapter, shared adapter, hook runtime, and Orca recognizer matched the checkout byte for byte. The OMP model was `openai-codex/gpt-6.2-sol` with medium effort.
- Used a new disposable Git project, a separate Orca coordinator shell and Run, and a terminal launched with `orca --environment local agent launch --agent omp --surface terminal`. Cachetoast was installed in the disposable project before launch. A read-only project observer recorded presence flags and input and lifecycle events inside that OMP process. It returned no hook decisions and made no changes to environment variables, delivery or launch arguments. It checked five named fields and recorded no values or credentials.
- The parent brief request for `ctx_5ea59d538933` returned `forbidden` because that Dispatch belongs to another caller or Run. The worker used its own bounded dispatch and [the prior adapter-assisted evidence](cachetoast-07.md).

## Stock recognition and channel

| Source | Observation |
| --- | --- |
| OMP process, session start and prime input | `ORCA_TERMINAL_HANDLE` and `ORCA_PANE_KEY` present. `ORCA_AGENT_SESSION_ID`, `ORCA_CLI_COMMAND` and `ORCA_STRUCTURED_SESSION` absent. |
| Orca agent list after prime | Orca reported an agent session UUID for the same pane key. |
| Orca Dispatch record | A matching terminal handle and pane key, with a null assignee session ID. The coordinator requested `dispatch --return-preamble --full --json` without `--inject`. |
| Original returned preamble | Standard Orca worker heading, task and Dispatch IDs in the embedded commands, bare `--from term_<pane>`, and no `orca_session_id:<UUID>` before the task delimiter. The exact disposable preamble had SHA-256 `13e6df68aa6f02392c1e5793a54f881d137089444cdd8d0db6a04a33b11be325`. Its task asked for a fixed text reply and forbade tools, commands, writes and mail. |

The presence of the terminal handle satisfies the Orca marker check. The original preamble fails recognition first because the full-dispatch branch requires an `orca_session_id:<UUID>` in the preamble. Consequently `needsPromptDelivery` is false and the hook takes its normal local handoff path when a handoff is due. Correcting only the preamble would still leave the transport unavailable because channel qualification requires both missing fields. See [the recognizer and channel predicate](../../lib/orca-signal.mjs) and [the hook routing](../../lib/runtime.mjs).

## Due prompt in stock OMP

- The `CTG6_PRIME` text-only turn completed with 12,831 context tokens. The 5-minute project TTL set a 240-second deadline. A 100,000-token minimum kept that prime below compaction eligibility. After the deadline, the test lowered the minimum to one token in the disposable project's Cachetoast config. Cachetoast recorded no compaction.
- The test submitted the original preamble once with `orca --environment local terminal send --terminal <pane> --text <original-preamble> --enter`. Terminal send recorded input acceptance 287.056 seconds after the last activity. Orca's delivery observation for this provider was unsupported. The OMP terminal printed “Warning: Cachetoast held this prompt!” and `/cachetoast-handoff <key>`. The saved handoff's pending-request block matched the original preamble byte for byte. `cachetoast handoff --key <key>` returned the matching file.
- The observer recorded `before_agent_start`, `agent_start`, `turn_start` and `agent_end` for the prime. It recorded none for the held input through the final readback about 30 seconds after submission. Its input callback did not see the held input. The terminal notice and exact saved preamble establish that Cachetoast received it. Cachetoast recorded the hold five milliseconds after terminal submission, kept the original activity clock and recorded no confirmed Orca hold, dispatch recovery or signal error. The disposable coordinator inbox retained exactly the two rows from the raw CLI control.

This shows local model suppression and a usable saved receipt. Backend delivery and the failed-delivery continuation warning require the Orca delivery branch, which the original preamble did not reach.

## Raw Orca CLI control

Invoked the installed Orca CLI from the disposable project with no ambient Orca identity. Each send used `--environment local`, the explicit disposable `--run` and `--to run:<test-run>`, the original Dispatch and task IDs, `--type escalation`, and a distinct fixed subject and stdin body via `--body-file -`. Only `--from` and the case marker varied. These sends ran separately from OMP and Cachetoast.

| Explicit sender | CLI result | Coordinator inbox |
| --- | --- | --- |
| `orca_session_id:term_<pane>` | Exit 1, `ok:false`, `worker_identity_changed`. Orca said the sender was not the exact process that owns the Dispatch. | One `Rejected escalation` diagnostic with `_orcaLifecycleRejection.code=worker_identity_changed` and the original `CTG6_RAW_malformed` marker in its diagnostic body. |
| `orca_session_id:<reported-agent-UUID>` | Exit 1, `ok:false`, `session_caller_chat_not_declarable`, and `effectsApplied:false`. This is the CLI diagnostic for the UUID listed against the OMP terminal. | No `CTG6_RAW_agent` row. |
| Bare `term_<pane>` from the original preamble | Exit 0, `ok:true`. | Exactly one accepted escalation with subject and body `CTG6_RAW_terminal`. Its message ID, sender, Run, recipient, payload and all other fields shared with the send receipt matched the full readback. |

The bare handle validates this explicit CLI route to the Run. It supplies no evidence that stock OMP reached the CLI. The UUID result tests a declarative `--from` with a clean caller, leaving actual session-authenticated calling behavior outside this observation.

## Synthetic hook controls

Offload job `aa246fc7` invoked the unchanged Cachetoast hook directly with a simulated 241-second idle interval. It replayed the original preamble from Orca and used a separate copy with one synthetic UUID line added before the task delimiter. It supplied synthetic channel values where indicated and counted calls to an in-memory function that returned success. No model or CLI ran in these controls.

| Preamble | Channel fields | Recognized / delivery eligible | Hook result |
| --- | --- | --- | --- |
| Original | Absent | No / no | Local block, saved receipt, zero sends. |
| Original | Present | No / no | Local block, saved receipt, zero sends. |
| UUID line added | Absent | Yes / yes | Continued with the warning “Orca CLI command or agent session ID is unavailable,” saved receipt, zero sends. |
| UUID line added | Present | Yes / yes | Blocked after one simulated successful send and saved the receipt. |

The two original-preamble cases isolate the recognizer from transport. The recognized case with missing fields isolates channel qualification and the warning path. The simulated success verifies the hook branch, with backend behavior covered separately by the raw CLI control.

## Fleet check

Offload job `3a35ac58` reported `fleet bundle: current (v17, offline integrity only)`. Job `bed0db11` confirmed the explicit scoped Codex launch and medium effort. Offload job `8d27e5b4` reported `DEGRADED` because its final log had no usable summary after infrastructure failures on three devices. Its retained log had no probe results. The repo-scoped Offload run `aa246fc7` completed all four controls.

## Chain of Custody

- Author — Codex executor, `openai-codex/gpt-6.2-sol`, medium, explicit Fleet v17 scoped launch.
- Dispatcher — Cachetoast Work-Orchestrator, task `task_db27497f39fa`, Dispatch `ctx_2c1aad5da6b9`, parent item Dispatch `ctx_5ea59d538933`.
- Cross-family OMP review and editorial custody — Pending the coordinator's review of the exact candidate commit.
