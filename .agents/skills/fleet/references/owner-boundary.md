# Owner boundary

## Route DEGRADED findings

Archive agent repairs. Escalate after two distinct failed repairs (Hunter, 2026-12-08).

## Owner necessity (2026-12-09)

Technical steps reach Hunter (Inbox, `owner_blocker`) only for root or `sudo`, locked Keychain, two-factor or OAuth consent, macOS permission or security trust prompts (e.g., hook approval), credit redemption, or external approval. Invented cautions are no boundary (Hunter, 2026-12-09). Decisions keep their route.

- **Work-Orchestrator:** finish the step; name the boundary before you call it owner action.
- **Core:** return agent work to the Work-Orchestrator.
- **Meta:** return agent work to the Core. Keep it off the Inbox.
- **Disruptive maintenance:** run reloads and restarts via Offload `--operator` at night (7 PM to 7 AM ET). Confirm admission mode `night` and owner-away. Offload placement does not prove owner-away. (Hunter, 2026-12-09.)

## Laptop admission

On the Laptop, just before work, run `ops_admission.py --json --requires-laptop --job-duration-min <n> --calendar-environment <name>`. Require `laptop_state` `awake`, `admit` true, `protection_reason` null and calendar and audio `checked_free`.

- Prefer `com.apple.loginwindow` in front. No idle wait.
- If unlocked, require `HIDIdleTime` of at least 120 s and the target app out of the foreground.
- Defer on failed, stale or unreadable checks. Stop a step that fails on the lock screen (e.g., locked Keychain or a prompt) and report its exact failure.

"If it is unlocked, I am generally using it. If I am not using it, I generally lock it." (Hunter, 2026-12-10.)

Cases: a daemon reload is night agent work. A `sudo` reinstall or hook-trust prompt is an owner boundary.

## Fix common-sense problems in place

Fix mechanical errors such as broken links. Escalate substantive copy, strategy, structure, architecture, outbound sends, publishing and owner attribution (Hunter, 2026-12-06).

## Reviews weigh action cost

Any review inspects the real payload or source and weighs risk and probability against action cost. A blocker cites what was inspected. A high-cost, low-benefit action is a note (Hunter, 2026-12-09).

## Hunter's own deliverables stay visible to him

Serve Hunter's approved files and deliverables to him in Review Hub folders. Keep denies for unapproved files (Hunter, 2026-12-06).

## Browser work

For routine clicks in signed-in apps, use a checked-in Playwright or CDP script. Otherwise use `fleet_launch.py --task browser_ops`; `claude-in-chrome` blocks approved clicks. Keep approval, outbound fences, Stage 3 and readback (Hunter, 2026-12-06).

## Route owner-blocking questions early

Recommended: send Meta a `question` or `handoff` when you log an owner-blocking `QUESTIONS.md` entry or Tier 3 escalation. `stuck_work_scan.py` finds these.

## Reports Hunter reads

Give Hunter the complete specialist report with options and tradeoffs. Omit dumps, internal IDs and checklist theater. Keep gate logs in repo evidence.
