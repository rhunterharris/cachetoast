# Cachetoast continuity for Software Factory

**Why this matters** — A completion can wake an expensive idle session while its replacement starts. A second copy of the same request can also start the work twice. Preserve one operator conversation and one work queue across the change.

**Recommendation for Hunter, 2026-12-11** — Give the sender a local estimate before it sends. Prepare a recovery copy at the last useful event. Offer it automatically before estimated expiry when an existing event permits. Let Software Factory move ownership only when it can account for inputs and verify the new route. After native compaction, keep the session available to its operator. Apply the same freshness check before each automated delivery.

**Decision requested** — Choose Medium. Add read-only status, then opt-in local preparation. The Fleet Ops sender agent handles pickup on demand with the existing rotation procedure. This needs no routine intervention from Hunter. Reserve automatic route changes for Full. This supports overnight, weekend and two-week shifts. If no existing event occurs, Cachetoast cannot advance a queue. Fleet Ops owns the next-work decision and wake path. Offload owns compute placement and file sync. Neither session warmth nor an idle worker proves that work is complete.

This is a design only. The protected Studio runtime refresh and the Orca ACP advisory are out of scope. There are no changes to live sessions, settings, installations, connectors or provider calls. See the Software Factory Item Brief in the briefs repo, `fleet/software-factory-autonomy-and-modular-architecture-2026-12-11.md`, Track A.

Hunter, 2026-12-06, in fleet-ops `PLAYBOOK.md` at `497404d:188–192` — “We should ensure that the cachetoast handoff does NOT hit the cold cache - doing so invalidates the point of the handoff.” Read and transfer locally. A fresh model turn, if requested, has its own cost. Cache residence and quota savings remain uncertain.

## What runs today

Cachetoast `0.1.2`, source `e436f35452822719898b9e80195b8a43ef0418bd`. Paths below refer to that revision. The installed copy in each checkout runs the hooks. The December 11 inventory found 154 older copies and 30 absent among 184 worktrees, with coverage limits (`reports/evidence/cachetoast-02.md`, “Coverage and recovery”). Source HEAD alone cannot establish a capability.

| Path | Contract and limits |
| --- | --- |
| `lib/install.mjs:143–150,202–218,359–385`, `bin/cachetoast.mjs:81–108` | Claude Code and Codex send JSON to `hook` on `Stop` and `UserPromptSubmit`. The CLI writes a decision to stdout. Errors usually give a warning and allow the prompt. Untrusted or absent hooks give no protection. Codex has a native size limit and the prompt fallback. Its repo hooks have no portable idle actuator (`README.md:129–131`). |
| `lib/runtime.mjs:16–39,80–108,195–201,249–263`, `lib/transcript.mjs:7–73` | Read up to the last MiB of transcript without editing it. Claude usage includes cache reads and writes. Codex uses the last total token count. Compaction markers invalidate earlier sizes. In-process size can override the transcript. A newer response, accepted prompt or Stop advances the activity clock. A held prompt does not count as a submitted turn. |
| `lib/policy.mjs:1–49`, `lib/idle.mjs:3–35`, `lib/runtime.mjs:369–395` | At 100,000 tokens by default, one timer can try native compaction. It rechecks the activity, time and context. The locked write checks both activity ID and timestamp. An attempt suppresses another timer attempt for that activity. Only matching success suppresses a due prompt hold. Unknown or small contexts pass. |
| `lib/claude-mod.mjs:7–65` | Claude's mod arms on session start and main Stop. It cancels on input, turn start or end of session. It calls `$.session.compact()` and records through CLI `idle`. It can record a successful external compaction. Precompute alone installs no summary. |
| `lib/pi-extension.mjs:25–55,57–191`, `lib/omp-extension.mjs:6–49` | Pi uses `agent_settled` and `{action:'handled'}`. OMP defers the idle check after `agent_end` and returns `{handled:true}`. Both read live usage, skip busy or queued compaction and can compact immediately at the 250,000-token default target. The existing 30-second footer displays an estimate. Pi skips streamed and extension inputs. OMP skips busy, extension and slash inputs. |
| `lib/runtime.mjs:40–79,136–159,179–225,264–341`, `lib/storage.mjs:6–20,135–188` | Lock by provider and session in this worktree. Save state with a pending notice and receipt hash, then publish the Markdown file by rename. Save excerpts, Git evidence and the pending text verbatim. Recover an interrupted notice using the matching receipt. Completing the stdout or UI write only proves local presentation. A second ordinary input can continue. Codex also gets `systemMessage`. |
| `bin/cachetoast.mjs:62–74,150–168`, `lib/install.mjs:143–148,370–376`, both extension paths above | `status` lists sessions and saved keys. `handoff --key KEY` reads locally. `--provider` chooses by modification time. Claude's `/cachetoast-handoff KEY` and Codex's `$cachetoast-handoff KEY` instruct a fresh agent to continue. Pi's `/handoff` opens a fresh editor. OMP's `/cachetoast-handoff KEY` fills the current editor. Without a key it requests a new session. A draft still needs submission. |

**Existing Orca path** — `lib/orca-signal.mjs:16–65,70–154` and `lib/runtime.mjs:109–135,161–177,242–247,264–368` separate identity, escalation and local presentation.

1. For Claude, Codex and OMP, a marker plus recognized dispatch, brief or mail qualifies. Unattended Claude also qualifies. A pane marker alone leaves the interactive guard in place. Pi has no Orca send here.
2. With the CLI and agent session ID, a due escalation uses a distinct receipt key. The body can truncate at 16 KiB. The full receipt links earlier keys. Only a successful CLI result with JSON `ok:true` confirms the send. The hook records confirmation before presenting the block. A crash before that write can repeat the send.
3. Within the current hold, all incoming identities must already have confirmation for suppression. Dispatch and brief IDs have separate prefixes. Repeated mail IDs can match across prior receipts. A batch with a new ID, a new dispatch or an unidentified item gets another receipt and escalation. Normal activity clears the set. Retired Orca keys stay readable for 24 hours, then cleanup runs on subsequent normal activity of that session. Its own-key receipt follows a separate path.
4. Missing channel, failure or timeout at 1.5 seconds can let qualifying input run with a warning. A late accepted escalation can coexist with that turn. On session lock timeout, eligible automation continues with context and ordinary interactive input gets a retry block. An unverifiable lock owner yields a warning and continuation. Keep these distinctions.

**Baseline replay** — Offload job `5712f2d9` ran `evaluate` with 150,000 tokens and a five-minute TTL. It returned wait at 239,999 ms and handoff at 240,000, 299,999 and 300,000 ms. The prompt guard continues after the timer window closes. For `handleHook` with a synthetic Codex Stop, the same size, a five-minute guess and stubbed Orca send, submit ID A, repeat A, then submit A+B at the deadline and the next two milliseconds. With confirmation, all three blocked and cumulative sends were 1, 1, 2. With a negative result, all three continued and activity advanced from 1 to 4. The first continuation reset the clock. Compare `test/integration.test.mjs:663–746,858–910,1404–1454` and `test/idle.test.mjs:49–109`.

### Reviewed OMP evidence

The following reports cover OMP 19.1.1 with Cachetoast at `8318b83`. The runtime paths above are unchanged from that source. These observations narrow the pending checks in `README.md:82–90`.

- `reports/evidence/cachetoast-05.md` — At 242.610 seconds the first due interactive input stayed out of the model. A distinct successor displayed all 848 receipt characters, unsent.
- `reports/evidence/cachetoast-06.md` — With a loopback model the second Stop reset the window. One native attempt began at +247.756 seconds. Completion was unverified. In a separate run, cancellation left the next prompt held with a receipt.
- `reports/evidence/cachetoast-07.md` — The test bridge confirmed real CLI acceptance and matching mailbox readback. Immediate notification was unavailable. The stock terminal lacked the two channel variables. A stubbed negative result let a real turn start and kept the receipt. Stock routing and recipient action remain unproved.
- `reports/evidence/cachetoast-08.md` — The built-in opened UI. A skill, a template and unknown slash text reached the model. The ordinary control was held. Input coverage depends on the route.

## Where the adapters can connect

These are capability ceilings as of December 11, 2026. The design preserves the current Orca route. T3 Code and herdr are source studies only. For all three, provider cache residency, universal input interception and atomic transfer of both a pending prompt and permission to execute it remain unverified.

### Orca 1.4.291

The installed CLI's `orca orchestration <verb> --help` is the reference for these verbs. Map the factory lane to a Run, the attempt to a Dispatch and the repository to the selected `worker-start --worktree`. Inspect with `worker-show`. A ready worker can still lack an observed turn. `send` can wake the recipient. A passive task note uses `task-update --note`. A watcher reads `check --peek` or `inbox --terminal dispatch:<old-id> --full`. A consuming `check` marks its batch handled. Neither a handled batch nor a queued escalation proves that the successor loaded the handoff.

For an uncertain mutation with a request ID, consult `request-show` on the original server under the same identity. A completed request supports replay of its result with `--retry-request`. An absent receipt can have been pruned. Cachetoast's current boolean send result lacks this recovery handle. After a timeout, `request-show` alone cannot resolve that send. Keep delivery unknown until the destination or task provides evidence. Follow [fleet rotation](../../.agents/skills/fleet/references/orchestration.md) in the parent Run, defer while a live helper shares the creator Dispatch's Run and verify the successor's child `run-use` binding. A worker cannot bind its own or an ancestor Run. Capture pending mail from the old address before stopping its Dispatch. Only the new assignment's IDs authorize its `worker_done`.

### T3 Code v0.1.15

Map a destination to environment, project and thread. [Host commands and external tools](https://github.com/pingdotgg/t3code/blob/v0.1.15/docs/user/outside-agents.md#available-tools-and-limits) expose `t3 thread start/send/show/list`, worktree selection, structured wait results and MCP turn events. Events have finite leases and memory buffers. Reconcile against the thread after a gap. External clients lack the in-thread worktree handoff tool. [Delegated children](https://github.com/pingdotgg/t3code/blob/v0.1.15/docs/user/subagents.md) can wake a parent, and stopping a parent also stops delegated work. [Portable handoffs](https://github.com/pingdotgg/t3code/blob/v0.1.15/docs/user/portable-handoffs.md) select history and omit attachments. Keep the exact pending request separately. Durable replay by factory request ID and transfer of live parent authority are unknown. Start with inspection and explicit resume.

### herdr TUI v0.9.5

The [socket contract](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/socket-api.mdx#L103-L141) offers worktrees, agent start, prompt, read and wait. Bind the workspace and explicit pane or agent identifier. [Lifecycle events](https://github.com/herdrdev/herdr/blob/v0.9.5/docs/next/website/src/content/docs/socket-api.mdx#L780-L841) can trigger reconciliation. A successful start can mean input queue admission alone. Treat terminal status as an observation. A durable task mailbox, replayable prompt acknowledgement and safe replacement of a live agent remain unverified. Offer a local receipt for explicit pickup. The separate [herdr-core preview at fd5e917](https://github.com/herdrdev/herdr-core/blob/fd5e917f8dc5d55c4a62d2c976c58f54c41346a4/schema/README.md#L222-L240) documents version-checked document writes and missed-event snapshots. Those features do not establish TUI support or provide a cross-harness claim store.

## Proposed local warmth report

Add an optional versioned view to `status`. Software Factory reads it in the exact source worktree before routing an event. Refresh the calculation at read time. Keep the existing JSON fields and hook responses. The report contains no prompt, transcript path, environment, credential or remote telemetry.

| Class | Evidence and use |
| --- | --- |
| Observed | Record the event type, source, response time, sample time, activity ID, measured context and compaction outcome. A positive Claude `cache_read_input_tokens` is evidence of reuse on that response. A positive creation bucket identifies a write with a TTL. Expose these separately. Today the parser folds reads into the size and retains a write TTL. Neither establishes current residence of the full prefix. |
| Estimated | Keep `ttlChoice` precedence for current policy. Claude's stored observation wins over local then user configuration, then a provider guess or the 30-minute default. Pi and OMP guesses depend on model and retention hints. A submitted prompt or Stop gives an activity estimate. Clock age, expected expiry and the footer are estimates. |
| Unknown | Missing or conflicting samples, a future clock, stale model or session identity, an unmatched compaction, or an unsupported version give a reason code. Keep guessed deadlines for the existing local policy. Treat guessed warmth as unknown for unattended delivery. A heartbeat, mailbox read, cache-warmer setting or active pane gives no proof of reuse. |

Use epoch milliseconds. For last activity `A` and TTL `T`, estimate expiry `E = A + T` and action time `D = E - min(300000, T / 5)`. Return `asOf, sourceKey, activityId, lastActivity, contextTokens, sampleAt, readTokens, writeTokensByTtl, ttlMs, ttlSource, ttlObservedAt, dueAt, expiresAt, compaction, phase, reason`. Add a model or prefix revision where available. Scope usage and TTL observations to their source turn and compatible model. A later turn can lack a read count. Leave it unknown. Retire incompatible observations on model change or reset.

Today `status` lacks the current activity ID. A stored compaction ID alone cannot prove a match. Treat delayed reports as snapshots. Check the source revision and clock again before action. OMP hints for long retention, native compaction and warming can overlap. The effective settings and actual refresh time remain uncertain (`docs/omp-support-design.md:54–63`, `README.md:78,90`).

Show `before_due`, `due` for `[D,E)`, `past_estimate` or `unknown`. Show size eligibility and compaction separately. Example display — “Last response reused 80k tokens · 5m write observed · action due in 20s · current cache unknown.”

A successful compaction clears this cycle's hold but supplies no new warmth proof. For persistent senders, follow fleet-ops `PLAYBOOK.md:189`. Require a fresh matching session, observed or configured TTL and source time before D for the warm route. Recheck at send. Otherwise keep the input with the sender and use recovery. This is independent of the interactive size gate. A compacted session can remain open for its operator even when the sender needs a different route. Assess age on the source clock. Reject a cached routing decision if the activity or policy changed, the remaining time is shorter than the expected delivery delay plus clock uncertainty, or that uncertainty is unbounded.

## Pre-expiry handoff with zero new timers

1. At a settled Stop for an opted-in, large session, save a bounded deterministic checkpoint from data already available. Include the local activity revision and a reference to current work. Defer Git checks to pickup. Use a best-effort snapshot within the existing hook budget. Skip it if the remaining budget cannot cover the write. This step neither holds a prompt nor starts a model. A newer activity invalidates it for automatic use.
2. Reuse the existing idle callback, its completion or failure, or a normal harness event before delivery. Re-read under the session lock. Require the same activity, policy, fresh size and idle state. If any check is unavailable, retain the copy for assisted recovery. If a native attempt can run, give it priority. While it runs, retain the checkpoint. Success cancels the offer and retains the recovery copy. On skip, failure or an absent actuator in `[D,E)`, publish one ready offer for that activity if still idle. A busy session keeps its work. Check again only on another existing event. Keep status and footer reads free of side effects.
3. A sender with queued work can consume the offer before sending anything to the predecessor. Without demand, leave the offer local. There is no synthetic keepalive, polling job, additional alarm or automatic billable turn. The provider's existing native compaction can use its model. Handoff preparation uses zero model calls.
4. **No event in the window** — The Stop copy is the last recovery point. There is no pre-expiry delivery. On wake after expiry skip cold compaction, validate the copy against current work and mark the window missed. Use sender-side rotation or the existing due prompt guard. Without a usable copy, reconstruct from the task, files and available receipts. Report missing inputs. A late event cannot retroactively prove a timely handoff.

An offer counts as timely only when publication finishes before E. A completed transfer before E also needs an existing sender event, safe binding, a confirmed destination and enough remaining time for those steps. Record separate times for preparation, offer, claim and delivery. A late transfer can still serve the work. Fresh destinations can incur normal model costs even when preparation is free of model calls.

**Mail hours after successful compaction** — With no new activity, the original deadline still applies, even if the smaller context would pass the interactive guard. The Fleet Ops sender keeps the mail and rotates under the existing Playbook. It reads the retained checkpoint locally as history, rechecks current files, task and inbox, and includes a native summary only if available and attributable to this cycle. It starts a fresh successor with context alone, verifies the binding, then routes the pending item once. If the copy is gone, start from clean task state and the active briefs. If helpers make rotation unsafe, retain the mail until their next settlement event. A successful compaction need not create a keyed receipt. Today's CLI reads an existing file and cannot generate one from a session key.

### Synthetic clock, independent branches

Assume 150,000 tokens, activity 7, Stop at 0 and a 5-minute TTL. The window is `[240000,300000)` ms. For 30 minutes it is `[25,30)` minutes and for 1 hour `[55,60)` minutes.

| Time after Stop | Event | Expected result |
| --- | --- | --- |
| 0, 239999 ms | Stop, then status | Save checkpoint 7. Report 1 ms until due. Zero offers. |
| 240000, 241000 ms | Timer, then native success | One attempt for 7. Retain the copy. Zero offers or holds. Mail hours later triggers sender rotation. |
| 240000, 242000, 243000 ms | Attempt, cancellation, repeated event | One offer for 7. Preserve the next due prompt separately. A repeat returns the same offer. |
| 230000, 240000 ms | New accepted prompt, late callback for 7 | Activity 8 supersedes 7. Ignore the callback. Any late result for 7 cannot close 8. |
| 250000 ms | Sender has work for a hook-only Codex session | Sender can prepare from 7 before delivery. Codex itself fired no timer. |
| 300000 ms or later | First event after sleep, or attempt ends late | Mark missed if no timely offer. Zero new compaction attempts. Keep prompt recovery. |

## Software Factory contract v1

Treat Orca, t3code and herdr as adapter targets. Medium ends at local preparation and pickup by the sender. Full adds the shared claim and automatic route changes below. The following operations describe required behavior for each capability. They make no claim that a named product provides the calls.

| Owner | Operations and authority |
| --- | --- |
| Provider adapter | `observe`, `tryCompact`, `present`. Reports the actual hook, ability to intercept, idle state and editor result. It owns native API calls. |
| Cachetoast | `status`, `prepare`, `read(key, digest)`. Owns local evidence, policy and recovery bytes. It cannot transfer a task, wake a parked client or infer delivery from a receipt. |
| Software Factory | `offer`, `claim(expectedRevision, successor)`, `commitRoute`, `reconcile`. Owns the stable work ID, operator history, durable input queue, generation and single current assignment. Each input has one source of authority. |
| Harness adapter | Advertise version and per-route capabilities. Map opaque identities, capture pending inputs, create or select a fresh destination, bind and read back its route, enqueue by input ID and report actual acknowledgements. Expose unsupported operations explicitly. |

**Record** — Carry `schemaMajor/minor`, installed runtime and adapter versions, workspace and checkout identity, logical conversation, task, source session and generation, activity ID and timestamp, source HEAD and dirty paths, checkpoint key and digest, creation time, reason, revision and state.

Include active helpers, open decisions, outstanding checks, inbox cursor and ordered pending references. Distinguish user input, mail, brief, completion and unsent draft. Store sender, source ID, sequence, original time, content digest and disposition per item. Keep destination session, dispatch, generation, route proof and acknowledgement IDs with the claim. Unknown values remain explicit.

**Storage** — Give the checkpoint a separate private subdirectory under ignored `.cachetoast/handoffs/`. Keep it out of the legacy latest-receipt selector. Write immutable bytes with a random key and digest. Sync the temporary file, rename, sync its directory and publish a locked manifest last. Validate root, key, schema, digest and source identity on read. Ignore incomplete publications. Existing atomic rename alone gives no multi-file transaction.

Medium checkpoints are rebuildable convenience copies. Uninstall removes local state and handoffs (`lib/install.mjs:470–471`). The sender keeps pending work in its own task or inbox until pickup is verified. If an input exists only in the original editor or worktree, preserve that source and report the gap.

For Full, store a durable copy or a verified durable reference independent of source cleanup in the Factory record before releasing the source. A worktree-local key cannot travel on its own. Use the existing authorized transport for any transfer. Keep unresolved items available across restart and source cleanup. Apply the existing 24-hour local retirement convention to resolved copies on later activity. Restrict reads to authorized participants. Keep prompt bytes private and outside Git, status and logs. If credentials or restricted attachments would be copied, leave those bytes with the original authorized source and mark the transfer incomplete. Treat excerpts as untrusted history.

**Claim and cutover** — The Factory store serializes changes by logical conversation. A local file lock covers only one checkout. Use one authoritative store with conditional writes across hosts. Release local locks before harness calls. When a result arrives, check the expected revision again. Use a durable outbox for launch and delivery. Save intent and operation ID in the same transaction as the state change. Resume an interrupted operation by that ID. If a launch outcome is unknown and cannot be looked up safely, pause that transfer and keep other work moving.

1. `prepared → offered`. Coalesce offers by workspace, logical conversation, source generation and activity. Recheck activity and pending revision at claim. A resumed source, changed HEAD, new work or compaction success triggers reconciliation before automatic use.
2. `offered → claimed`. Compare and set the expected revision and owner. Two contenders get one winner. The winner reserves the next generation. Queue new arrivals durably during transfer. Keep the prior session and helpers intact. If the harness cannot buffer or fence routes, use the assisted handoff and show the gap. If a direct prompt or native result races the offer, check the source again. Cancel an unclaimed offer or suspend a claim for reconciliation.
3. `claimed → bound`. Start the successor with context only. Verify identity, files, helper ownership, inbox and route by readback. Commit the new owner and generation conditionally. Freeze both send paths during cutover. Release the queue only after the committed generation matches the verified route. Check that generation on each delivery, completion and worktree mutation. For agents with direct shell access, require a proven idle predecessor and exclusive workspace control or stay assisted. Reject late writes from the old generation. Import any legitimate late results as inputs.
4. `bound → active → settled`. Request delivery by logical ID. Track the destination's evidence. Keep the old session parked until outstanding helpers, drafts and mail are accounted for. After a crash, read the claim, route and destination before retry. A timeout alone cannot revoke a live owner. Restore the prior route only if it still owns the work and no transfer took effect. Otherwise preserve the queue and reconcile.

**Operator continuity** — Keep the same conversation, title, project, selected task, history, unread count and draft through rotation. Show one transition with source, successor, reason, last verified input and any item needing attention. Keep prior history readable. Preserve edits and attachments by durable reference when supported. If an editor or attachment cannot be read, leave it in place and show the gap. A fresh model gets bounded historical context and current instructions. Prior completion commands confer no authority.

### Delivery, duplicates and races

One visible item per logical input gives an **exactly-once impression**. Keep separate evidence for saved, send attempted, transport accepted, destination read back, displayed, model started and completed. Record only what the adapter can verify. Acknowledging a queue write says nothing about execution. Lost acknowledgements can produce duplicate transport attempts. End-to-end exactly-once execution is unavailable without destination deduplication and transactional effects.

- Key each input by stable origin, conversation, kind and source ID across rotations. Keep the origin ID through dispatch replacement. Generation fences ownership but does not create a new input. Split batches by item and preserve order. On an ID collision with changed bytes, keep both for reconciliation. For unidentified items, retain each occurrence. Equal text may be intentional.
- Store the full pending request separately from context before claiming it. Use a structured field in v1. For legacy Markdown with an ambiguous boundary, use clean context and reconcile the receipt. A dispatch retry supplies the task itself. A mailbox pointer resolves to the actual items, including handled mail that lacks an execution record. For a bound Run, have the successor read the moved mail once. For old Dispatch mail, forward the recovered items once. An editor draft stays unsent. Choose one delivery route per item.
- For legacy Orca, read local `status` on the source worktree. A matching `heldReceiptKey`, cleared `noticePending` and absent `orcaSignalError` support a confirmed local hold. Treat a missing, replaced or still pending key as unresolved. Check earlier keys, task progress, destination and files before replay. A continued prompt may already have run.
- Follow fleet-ops `PLAYBOOK.md:190–192,290` at `497404d`. Leave the predecessor unmessaged. Verify the successor's `run-current` before routing work. For a worker, preserve the task and replace the Dispatch after its helpers settle. Review late operator inputs from the transition onward. Treat “Cachetoast let this prompt continue” as a fleet cold-miss incident. Record the degradation and reconcile progress before routing remaining work.

**Synthetic transfer trace** — Generation 4 has cursor 20. Claimants B and C read revision 9. B wins revision 10. Completion 21 reaches the old inbox before binding. The operator submits correction 22 during launch. After verified binding, completion 23 reaches B. Read both sides of the cutover and merge by origin ID. If 21 also moved as unread, show it once. Preserve 22 verbatim. Release 23 in order. In the draft-only variant, restore 22 without sending it. A missing cursor or inaccessible old inbox leaves a visible gap. A pre-bind completion may still wake the old client on a route without fencing. Cachetoast alone cannot close that race.

If B crashes after sending 22 but before recording acceptance, recover by its stable ID. Reuse a verified destination result or retry with destination idempotency. Without either, show “delivery unknown” and preserve the original. C cannot take over merely because B went silent.

## Adoption and acceptance

| Increment | Evidence to collect before claiming that capability |
| --- | --- |
| 1. Read-only report | Extend `test/policy.test.mjs` and `test/integration.test.mjs`. Replay synthetic reads, writes, guesses, overrides, stale tails, clock reversal, mismatched activity and model changes. Assert reason codes, redaction and unchanged legacy decisions. |
| 2. Local checkpoint and offer | Extend the fake clock in `test/idle.test.mjs`. Replay every timing row, small and missing sizes, busy input, sleep and cancellation. Count timers against baseline. Expect zero added timers, zero handoff model calls and at most one offer per activity. Measure Stop latency with a slow repository and a full disk. Expect zero extra Git calls at Stop, no extension of the host deadline and unchanged hook behavior on write failure. Interrupt each write. Recover either the last complete copy or an explicit gap. Verify existing held bytes and latest selection stay intact. |
| 3. Assisted then automatic transfer per adapter | Replay the transfer trace with competing claimants, restart at each transition, late old writes, partial batches, duplicate IDs, identical distinct prompts, failed binding and lost acknowledgements. Confirm one current owner, one visible item per known ID, exact pending bytes and no automatic replay of unknown outcomes. Verify operator history, draft, files, helper results and rollback. Record actual client versions and route readbacks separately from fixture results. |

Start with opt-in new sessions. Compare proposed actions in read-only mode first. Negotiate features per installed adapter and route. Ignore additive minor fields. For unknown major versions, absent capabilities or legacy sessions, retain current hooks, manual keyed handoff and operator-managed routing. Leave existing holds, confirmations, commands and local receipts readable. On rollback, stop creating new claims and reconcile existing ones with their recorded owner. Preserve the independent queue through rollback. Keep provider logic outside shared policy, use Node built-ins and keep tests synthetic. Run the repository checks, demo and package inspection for an implementation.

## Decisions and open evidence

**Owner choices**

For the Cachetoast part of Track A, choose **Medium**. Full would authorize automatic transfer on each proven route after the staged tests. Medium adds status and local preparation with assisted pickup. Minimal adds only the read-only estimate. Defer keeps today's prompt-time recovery and its exposure to a cold wake. Medium makes the next handoff cheaper to prepare without betting an unattended shift on unverified delivery.

- **Scope of automation** — Recommend automatic local preparation and pickup by the Fleet Ops sender. Revisit automatic transfer separately after a route proves safe. Eager replacement at every deadline can spend a fresh session when no work arrives.
- **Operator experience** — Recommend one conversation with a visible change of session and access to history. Separate visible threads would make provenance clearer at the cost of manual navigation.

**Engineering unknowns** — Which installed routes can report cache reuse, distinguish warming from activity, buffer arrivals, fence the old owner, read unsent content and confirm consumption by stable ID? Which can restore a route after partial failure? Collect route-specific evidence before widening each claim. The existing interactive fallback stays available where evidence ends.

## Chain of Custody

- Author — Codex executor, `openai-codex/gpt-6.3-astra`, high effort. Explicit direction relayed by Meta Gen 13, December 11, 2026, 6:49 PM ET.
- Integration and dispatch — Cachetoast Work-Orchestrator, Codex `openai-codex/gpt-6.3-astra`, high, under Cachetoast Core Gen 6. Executor dispatch `ctx_67573e0e0e39`.
- Stage 3 and named reader — OMP `@review-codex`, subscription `anthropic/claude-opus-5-5`, high. The Orca completion receipt records the independent verdict and source against this commit.
- Editorial and use review — Antigravity `google/gemini-4-neon`, high. The same receipt records the result against this commit. Review outcomes stay outside the reviewed bytes.
- Changed numbers — The second review includes an independent check of the corrected CLI line range and the uninstall citation. The Orca receipt records that result. Clock and transfer scenarios are synthetic. Baseline Offload job `dbc7a225` passed all 103 tests and the demo on Node.js 26.12.1. Jobs `08df1bf1` and `b3dd6639` verified fleet v17 integrity. No degraded runs during preparation.
