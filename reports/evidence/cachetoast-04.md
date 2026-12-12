# Cachetoast-04 · Who gets a completion during coordinator rotation?

**Why this matters** — A completion can reach the old coordinator while its replacement starts. Starting the same work from a handoff can then duplicate a turn.

**2026-12-11 · The race remains open.** The old coordinator could read the completion until the successor bound the Run. Unread mail moved with the Run. When a due Codex hook received a successful escalation reply, it blocked the prompt. A timeout let the prompt continue even when the stub had already recorded the escalation.

Tested Cachetoast `9c65b903160ad4456460fe823442c4cb4fcd714d`. The Orca routing check and the Cachetoast hook replay were separate experiments.

## Where the completion went

In Orca 1.4.291, four disposable shell panes represented the predecessor P, successor S and two workers. P created a test Run R and dispatched both tasks with `--return-preamble` before the switch. Each worker sent one normal `worker_done` with its own task and Dispatch, omitting `--to`. Both sends returned `ok:true` and `lifecycle:completed`. A and B stand for their distinct message IDs.

| Event | Effective binding from `run-current` | Mailbox evidence |
| --- | --- | --- |
| A completed before `run-use` | P held R. S had no Run. | P saw A with `check --peek` and left it unread. |
| S ran `run-use --id R` | P had no Run. S held R. | S saw the same A with `check --peek`. |
| B completed after the switch | S held R. | S ran a consuming `check` and received A then B. Each ID appeared once. |

`inbox --run R --full` showed both rows addressed to `run:R`, with `read` changing from 0 to 1. The shell test measured who could read mail. It did not observe automatic prompt delivery or a model wake. The test Dispatches had no creator Dispatch. A helper whose creator is in a different Run also uses the Run mailbox under the documented routing rule. A helper sharing its creator's Run can instead target the creator's Dispatch directly. Rebinding the Run does not redirect that address.

## What the guard did

On Node.js 22.22.1, the replay checked the Git blob IDs of the CLI, libraries and package manifest against the tested commit. Each case used a separate disposable directory and a synthetic Codex token count of 150,000 from one hour earlier. The 100,000-token minimum and configured 30-minute TTL made either recipient due after 25 minutes of inactivity.

The fixture put the creator Dispatch in a parent Run and selected the child Run's bound recipient at delivery. It then passed that recipient's session and a one-ID mail reminder to `bin/cachetoast.mjs hook --provider codex` as `UserPromptSubmit`. For the before case, the fixture selected P before switching to S and kept P as the hook recipient. Binding and prompt injection were simulated. The hook, file writes, CLI timeout and `status` reads ran on the landed code.

| Escalation stub response | Before switch, P | After switch, S | Final session status in both cases |
| --- | --- | --- | --- |
| Accepted and replied `ok:true` | Block | Block | `heldReceiptKey` matched the escalation key. No signal error. |
| Rejected with `ok:false` | Continue with warning | Continue with warning | No held key. `orcaSignalError` was “the CLI did not return a successful receipt”. |
| Recorded acceptance, then stayed silent past 1.5 seconds | Continue with warning | Continue with warning | No held key. `orcaSignalError` was “the CLI timed out”. |

In all six cases the hook called the stub with the selected recipient as `--from`, `--type escalation` and no explicit destination. The stub did not route the escalation to a real parent. The saved receipt contained the exact reminder and check command. It contained no completion body.

During each send, `status` already showed the matching held key with `noticePending:true`. After the hook returned, all six had `noticePending:false`. The four continuations advanced the activity clock and retired the key while keeping the handoff file. Neither a saved file nor a pending key proves the prompt was blocked.

A separate `handleHook` control on Node.js 26.12.1 used 120,000 tokens, a 5-minute TTL and a callback that always confirmed. A fresh successor returned `{}` with zero sends. A due predecessor blocked the same reminder twice with one send and the same key. A new message ID caused another send and replaced the current key. When the successor later became due, the original ID caused a third send. Deduplication applies within a session's idle period. It does not establish that only one coordinator acted on the work.

## What to do with the result

Check `status` in the receiving worktree for the same provider session. Match the escalation key to `heldReceiptKey`, require `noticePending:false` and check that `orcaSignalError` is absent. A pending notice still needs local presentation. A missing or superseded key leaves the earlier outcome unknown from status alone. Reconcile the task, mailbox and worktree before replacing work.

For a confirmed held reminder, verify the successor's binding and have it read the Run once. Forwarding a second copy of the request could repeat the work. After an accepted but unconfirmed send, acting on the escalation alone could also start a replacement while the original prompt proceeds.

Orca owns the timing of delivery during rebinding, the same-Run Dispatch route and live structured Codex hook approval and invocation. Cachetoast owns the guard's response to confirmation and its local receipt state. These checks did not measure actual model turns, duplicate execution or cache use.

Evidence paths at the tested commit include [the timing rule](../../lib/policy.mjs#L28-L40), [escalation and timeout](../../lib/orca-signal.mjs#L107-L150), [hold and continuation](../../lib/runtime.mjs#L203-L225), [receipt reuse and publication](../../lib/runtime.mjs#L287-L325) and [status](../../bin/cachetoast.mjs#L155-L165). The routing model follows Fleet Ops `PLAYBOOK.md` at `2e82d3b`, lines 189–192, and `reports/2026-12-06-orca-run-topology-proof.md` at that revision.

## Chain of Custody

- DEGRADED: The executor's first Fleet check reached its queue deadline under CPU and memory pressure. Offload confirmed cancellation. A second Offload check passed v17 offline integrity.
- Author and Work-Orchestrator — Codex `openai-codex/gpt-6.3-astra`, high, dispatched by Cachetoast Core Gen 6.
- Hook replay executor — Codex `openai-codex/gpt-6.3-astra`, high.
- Stage 3 and named reader — OMP `@review-codex`, subscription `anthropic/claude-opus-5-5`, high. The private exact-commit handoff records the verdict, source, separate readability review and any changed numbers.
