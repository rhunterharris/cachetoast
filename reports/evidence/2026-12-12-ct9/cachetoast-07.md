# Cachetoast-07 · OMP delivery from an Orca terminal · 2026-12-12

**Why this matters** — A hold on screen can leave the coordinator without a message. Check the mailbox and the saved key before assigning the work again.

**The original Orca shell Dispatch failed to deliver an escalation.** OMP held the prompt locally and the coordinator received no mail for it. Only the case with a synthetic session reference and a test-only terminal adapter delivered the escalation and held the prompt before model start. Treat a local hold alone as insufficient evidence of delivery.

**An unconfirmed send can start a cold turn.** In the injected failure case OMP warned and ran the prompt. The saved receipt remained available, so assigning the same request again could duplicate work. This path does not ensure a cold turn is avoided.

## Live results

Studio ran Cachetoast 0.1.2 at `a63066f766bfa987f5d8517b58322992a87c27be`, OMP 19.1.1, Orca 1.4.291 and Node.js v26.12.1. Each row used its own disposable Orca pane, OMP process, profile, Git project and Dispatch. A fourth shell owned the separate test Run. Its mailbox started empty.

| Input path | Idle since Stop | Receipt key fingerprint | Result from interactive input |
| --- | ---: | --- | --- |
| Adapted sender, real Orca CLI | 248.939 s | `8bac6bbb0e59` | Cachetoast recorded the hold at +1 ms. The adapter verified the saved prompt before calling Orca. The CLI returned success by +375 ms. No model start or new POST over the next 29 s. |
| Adapted sender, injected failure | 248.938 s | `d8c733035540` | The stub selected exit 0 and `ok:false` at +60 ms without contacting Orca. OMP recorded `before_agent_start` at +88 ms, `agent_start` at +89 ms, `turn_start` at +91 ms and `agent_end` at +98 ms. Two loopback POSTs contained the marker. |
| Original shell preamble, no adapter | 248.937 s | `0a6ff5c6eef7` | Local hold at +1 ms with the session key. No Dispatch recorded in Cachetoast, no confirmed hold and no matching mail. No model start or new POST over the next 29 s. |

Fingerprints are the first 12 hex digits of SHA-256 over each key or message ID. The verifier compared full values. In all three cases the terminal key matched the saved file. The file hash matched state, `handoff --key` returned the entire file, and the pending request matched the exact submitted prompt, including its unique marker.

**Delivery.** The CLI exited 0 with `ok:true` and reported queued delivery. It could not notify the coordinator immediately. The CLI message ID, coordinator inbox row and coordinator's own readback matched (fingerprint `97d36dc223f8`). The row had the expected Run, recipient, terminal sender, pane key, task and Dispatch. Its body matched the full outgoing body, including the OMP session, receipt key and blocked prompt. OMP displayed “Cachetoast held this prompt!” and the keyed command. The matching key appeared in `confirmedOrcaHolds` for that Dispatch and in `status` as `heldReceiptKey`, with `noticePending: false` and no signal error. Activity stayed at 2 with the original clock. Both held panes recorded only `input` in their observation windows.

**Fallback.** The terminal printed “Cachetoast let this prompt continue.” and “Cachetoast could not confirm the Orca escalation: the CLI did not return a successful receipt.” At `before_agent_start`, activity was 3, `orcaSignalError` held the failure reason, `holdCycleEnded` was true and `retiredReceipts` held the key. After the synthetic reply, Stop advanced activity to 4 and cleared the error. The receipt remained readable with no active or confirmed key.

The mailbox contained one Cachetoast escalation and one Orca “Worker stopped without reporting” notice. The latter quoted the fallback task marker and had no fallback key. The first verifier (job `5f9d14d3`) incorrectly expected that marker to be absent from all mail. Job `77e5a5ee` checked the same capture by subject, Dispatch, body and key and passed. No prompt or send was repeated.

## Method and limits

- The [earlier interactive check](../2026-12-12-ct8/cachetoast-05.md) proved that a fresh editor can load a local keyed draft. It had no Orca routing. This run checked delivery and fallback separately, using the [earlier adapter approach](../cachetoast-07.md). It started OMP in Orca shell panes. A [separate stock OMP agent launch](../omp-stock-orca-pane.md) also showed a local hold without Cachetoast delivery. Other launch modes may supply different routing fields.
- Use `terminal create` and `orchestration dispatch --return-preamble --full` without injection. Each returned shell preamble used a bare terminal handle and lacked a session UUID. The original shells lacked both channel variables. The control kept the preamble intact. In the other two copies, add one synthetic UUID reference before the task delimiter for [recognition](../../../lib/orca-signal.mjs#L16). Set `ORCA_AGENT_SESSION_ID` to the corresponding pane's terminal handle and `ORCA_CLI_COMMAND` to a disposable adapter. These are test inputs.
- Check the exact send arguments and test Run, coordinator, pane, task and Dispatch. For the real send, translate the prefixed sender to the original bare handle. Invoke the local Orca CLI with a clean environment, explicit test Run and Run recipient. Forward the unchanged body on stdin and pass back the CLI result. The failure branch returns only the injected receipt. All test mail stayed in that Run.
- Install the OMP adapter in each disposable project and compare its runtime libraries byte for byte with the checkout. Use isolated homes and the loopback model from the earlier interactive method. Load a read-only lifecycle observer before Cachetoast. Each prime completed a turn and measured 1,200 tokens. Set the temporary profile TTL to five minutes and leave the minimum at 100,000 tokens through the [240-second deadline](../../../lib/policy.mjs#L19). Check unchanged state, then lower only the disposable project minimum to one token and submit once with Enter. No timestamps were edited and no compaction occurred.
- Orca terminal send confirmed input acceptance only. The [input handler](../../../lib/pi-extension.mjs#L136), [receipt and signal sequence](../../../lib/runtime.mjs#L288), lifecycle events and loopback log distinguish a hold from a continued turn. The model and usage were synthetic. Provider expiry, billing and native compaction are outside this check.

The coordinator read both messages. The three test Dispatches were stopped and their tasks cancelled. All four tabs closed, the processes exited and the test Run lost its coordinator binding. No trust or authentication prompt appeared. The primary checkout, installed user hooks and provider settings were untouched.

## Chain of Custody

- Author and integration — Native Codex `openai-codex/gpt-6.3-astra`, high effort. The read-only executor used the same launch. Mac-Studio jobs `4f0b51a8` and `7cb58ab9` found fleet v18 current. Job `1e71dc22` passed 36 focused tests. Job `bca29045` passed all 103 tests and the demo on Node.js v22.22.1.
- Dispatcher — Cachetoast Core Gen 9, task `task_b1cf36ff70d5`, Dispatch `ctx_1a68b61dc21d`. The brief is fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-07`.
- Cross-family review, named reader, readability and number checks — The exact-commit handoff records the verdicts and launch custody. Studio job `f9b0f923` verified the OMP `@review-codex` pin as `anthropic/claude-opus-5-5` at high effort.
