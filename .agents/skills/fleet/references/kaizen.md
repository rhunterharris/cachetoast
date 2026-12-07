# Kaizen and SWOT cadence

Hunter (2026-12-05)

> Fleet ops - at the start of night shift, do a regular kaizen (self improvement) pass within each repo on sessions that occured that day.
> At the start/end of the week (Sunday)'s night shift start, do a kaizen / retrospection over all sessions over the past week.  This should retrospect over the daily kaizen loops.
> Once a month on the first Sunday of the month, this should be done over the month's session transcripts.  It should retrospect over trends over the month, as well as trends within the daily and weekly kaizen loops.
> Each session should look over what went well (what not to change) and what did not go well (what to change), with an emphasis on accuracy, speed, and efficiency.  Based on this framing, it should SWOT analyze the system (in this case, each repo with its goals, + fleet ops representing the overarching system).

- At night shift start (19:00 ET), each repo with sessions that day gets a kaizen pass. Sundays add a weekly pass over the week and its daily passes. First Sundays add a monthly pass over the previous month and its daily and weekly passes.
- Each pass records what went well (keep) and what did not go well (change), with "an emphasis on accuracy, speed, and efficiency" (Hunter, 2026-12-05). Then it does a SWOT of the repo against its goals.
- Each report keeps three lenses apart. "This kaizen run looks very tactical. Did it actually look across repos for patterns and fixes? What about operational or strategic problems or fixes?" (Hunter, 2026-12-06 7:22 PM ET).
  - **Tactical Workflow:** one repo's scripts, tests, and review steps.
  - **Operational / Throughput:** how fast work and questions move through the fleet.
  - **Strategic / Cross-Repo Architecture:** a failure pattern in two or more repos, and what slows owner approval or product delivery.
- Each report has a **What to Remove or Simplify** section: gates, ceremonies, and checks that blocked correct work, repeat another check, or gave false failures. A row there is a proposal. The pass removes nothing.
- Routing: a finding in one repo goes to that repo's Tier-2 with its lens. A cross-repo `change` pattern gets one fleet-level fix that names each member repo, not one fix for each repo. A cross-repo `keep` pattern (a shared strength) gets no fix. A **What to Remove or Simplify** proposal goes to the repo that owns the rule. `fleet-ops` owns the shared rules.
- The Tier-2 records each change as a repo kaizen item: in `SCOPE.md` where the repo has one, else in its Item Brief or work ledger. Fix the workflow, not the artifact, through the repo's own process.
- `fleet-ops` runs the scheduled passes and gates them with `<fleet-ops>/tools/kaizen_collect.py`. Procedure: `<fleet-ops>/specs/kaizen-retrospection-cadence.md`.
