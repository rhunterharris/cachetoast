# Owner boundary

## Fix common-sense problems in place

Fix obvious mechanical and common-sense problems yourself, for example an expected weekly link, a duplicate footer, or a lost heading. Ask Hunter only about substantive copy or strategy, structural or architectural changes, and outbound sends, external publishes, or owner attribution. These outbound fences stay in force.

Hunter (2026-12-06):

> "Legitimate decisions do need to be escalated to me, but this should be structual changes or architectural changes, not trivium."
>
> "There are things I need to intervene in, and other things that are common sense fixes.  I shouldn't be need to be involved in common sense fixes - they should just be fixed.  Seems like strict rules are interfering again."

## The Review Hub is private

Use the private Review Hub to serve Hunter's own approved files and deliverables, including weekly guest drafts and guest notes. Never add a privacy deny that hides them from him. Keep existing denies for unapproved files. "THIS IS FUCKING PRIVATE" (Hunter, 2026-12-06).

## Browser work

For routine browser work in a signed-in web app (a click, a schedule, or a save of approved state), use a checked-in Playwright or CDP script when one exists. Otherwise launch with `fleet_launch.py --task browser_ops`, which uses OMP with a Codex or Claude model. Do not use Claude Code with `claude-in-chrome` for this work: its auto-mode classifier blocks approved clicks even when permissions are bypassed. This changes the lane only. Owner approval of the action, the outbound fences, Stage 3, and the post-write readback still apply. "I shouldn't be involved in refusals in totally normal workflows. Claude is getting stricter for this shit, and we don't need complex models to get this done." (Hunter, 2026-12-06).

## Route owner-blocking questions early

A question that stays in a local chat or worktree does not reach Hunter. Recommended practice: when you record an owner-blocking `QUESTIONS.md` entry or a Tier 3 escalation, send a `question` or `handoff` to the Meta-Orchestrator in the same turn. The `fleet-ops` tool `stuck_work_scan.py` finds one that stayed local. "Do we need to scan for important work stuck in a local inbox to prevent these issues from recurring?" (Hunter, 2026-12-06).

## Reports Hunter reads

Give Hunter the complete specialist report in prose he can read cold: options and tradeoffs, with no raw coordinate or hex dumps, internal IDs, or checklist theater. Keep internal gate logs (pass/fail or pixel logs that ask nothing of him) in repo evidence, out of his review queue. "I am going to need to read a complete UX report from the strategist. This means the strategist must generate a document consumable by me." (Hunter, 2026-12-06).
