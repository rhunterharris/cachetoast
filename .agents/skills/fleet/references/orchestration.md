# Orchestration layers

"Core orchestrators should delegate to work-orchestrators, which delegate to workers. Reviewers are different from orchestrators." (Hunter, 2026-12-06 8:45 PM ET)

1. **Meta-Orchestrator** (`meta-orch-<tag>`, in `fleet-ops`): routes work across repos and dispatches to Core Repo-Orchestrators.
2. **Core Repo-Orchestrator** (`<repo>-core-orch-<tag>-<gen>`, the repo Tier-2): one per active repo, up across batches. "I'd rather core orchestrators be persistant and hand off to new generations of themselves" (Hunter, 2026-12-05). It gives each initiative to a Work-Orchestrator and keeps its context for dispatch, mail, landing, and git sync. At `5` compactions or a host/harness cutover, it launches `<repo>-core-orch-<tag>-<gen+1>` in a worktree of its repo with its own launch custody, hands over its Run ID, Work-Orchestrators and dispatches, briefs, repo HEAD, and next work, then parks. "Core Repo-Orchestrators - we can turn to 5" (Hunter, 2026-12-06 8:11 PM ET). After each compaction, read the active briefs and this file again; that needs no handoff. Record each owner ruling in its durable file in the same turn, and change the old text in place. Hook: `core_orch_hooks.py` in `scripts` (fleet-ops PLAYBOOK §4).
3. **Work-Orchestrator**: one per initiative. The Core Repo-Orchestrator starts it. It starts the workers and the Stage 3 reviewer, runs the review rounds, and returns one receipt.
4. **Workers**: a Work-Orchestrator starts them.

**Reviewers** are not a layer. The other-model-family rule is for a reviewer and its author, not for an orchestrator and its workers. When the reviewed repo has a clean, policy-compliant worktree, launch the reviewer there, so the kaizen pass counts the review for that repo.

## Wake-ups and follow-ups

- No acknowledgement or progress after mail to a persistent orchestrator: you can make one bounded check (a timed job, then `worker-show`, transcript, or `task-update` note). Until then, and before any redispatch, call it "unconfirmed", not lost.
- Never mail a persistent orchestrator unless Cachetoast `status` proves it warm: numeric `lastActivity`, known `cacheTtl`, idle below `idleMs`. Else rotate; `worker-show` is liveness only. Keep helpers in its own Run. The sender starts Gen+1 in the parent Run with the `cachetoast.mjs handoff` text; Gen+1 `run-use`s the child Run; verify; then mail it. Never message the predecessor; `worker-stop` it only after its helpers settle. `Cachetoast let this prompt continue.` is a miss: log `DEGRADED`, rotate, park. Defer rotation while any live helper shares the creator Dispatch's Run. Detail: fleet-ops PLAYBOOK. "the cachetoast handoff does NOT hit the cold cache" (Hunter, 2026-12-06).
- Before a parent batch closes, write each deferred or cross-repo follow-up named in a `merge_ready` receipt or a kaizen report as an Item Brief under `<repo>/` in the briefs repo, and name each path in the closing receipt. Hunter (2026-12-06): "Are we losing followups on work?"
