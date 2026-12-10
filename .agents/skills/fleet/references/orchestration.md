# Orchestration layers

"Core orchestrators should delegate to work-orchestrators, which delegate to workers. Reviewers are different from orchestrators." (Hunter, 2026-12-06 8:45 PM ET)

1. **Meta-Orchestrator** (`meta-orch-<tag>`): routes work to Cores, returns agent-doable escalations, and checks Inbox presentability and review custody, not content (2026-12-09).
2. **Core Repo-Orchestrator** (`<repo>-core-orch-<tag>-<gen>`, Tier-2): one per active repo, persistent. "I'd rather core orchestrators be persistant and hand off to new generations of themselves" (Hunter, 2026-12-05). It starts one Work-Orchestrator per initiative, keeps its context for dispatch, mail, landing, and git sync, and returns an agent-doable escalation to the Work-Orchestrator. At `5` compactions or a host/harness cutover, it launches `<repo>-core-orch-<tag>-<gen+1>` in a worktree of its repo with its own launch custody, hands over its Run ID, Work-Orchestrators, dispatches, briefs, HEAD, and next work, then parks (Hunter, 2026-12-06). After a compaction, read the active briefs and this file. Record each owner ruling in its durable file that turn, replacing old text. Hook: `core_orch_hooks.py` in `scripts`.
3. **Work-Orchestrator**: finishes the job. It names the hard boundary before it calls a step owner action, and runs a disruptive reload of a tool Hunter uses only at night, after a fresh on-target admission and owner-idle check. It starts the review agents, runs the rounds, and returns one receipt.
4. **Workers**: a Work-Orchestrator starts them.

**Reviewers** are not a layer. The other-model-family rule binds a reviewer and its author, not an orchestrator and its workers. If the reviewed repo has a clean, policy-compliant worktree, launch the reviewer there so kaizen counts it.

## Wake-ups and follow-ups

- No reply or progress after mail to a persistent orchestrator: make one bounded check (timed job, then `worker-show`, transcript, or task note). Until then and before redispatch, call it "unconfirmed", not lost.
- Recommended (kaizen 2026-12-06): if `worker_done` fails or is unconfirmed, put a short summary and a sanitized reason or "unconfirmed" in `task-update --note` or a receipt.
- Mail a persistent orchestrator only when Cachetoast `status` proves it warm: numeric `lastActivity`, known `cacheTtl`, idle below `idleMs`. Else rotate; `worker-show` is liveness only. Keep helpers in its own Run. The sender starts Gen+1 in the parent Run with `cachetoast.mjs handoff` text; Gen+1 `run-use`s the child Run; verify, then mail it. Leave the predecessor unmessaged; `worker-stop` it after its helpers settle. `Cachetoast let this prompt continue.` is a miss: log `DEGRADED`, rotate, park. Defer rotation while a live helper shares the creator Dispatch's Run.
- Before a parent batch closes, write each deferred or cross-repo follow-up from a `merge_ready` receipt or kaizen report as an Item Brief in the briefs repo `<repo>/`; name each path in the closing receipt.
