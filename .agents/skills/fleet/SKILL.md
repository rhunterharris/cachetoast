---
name: fleet
description: Shared fleet rules for each repo. Covers Stage 3 review, cited proof, owner attribution, launch custody and routing, reports and Chain of Custody, links, DEGRADED lines, fetch before work, and ops signals. Read before you dispatch, review, land, or write an owner report.
---

# Fleet rules (bundle v13)

`fleet-ops` releases this bundle. Each repo keeps its own rules in its `AGENTS.md`. Check this copy with `python3 .agents/skills/fleet/scripts/fleet_check.py` and report each `DEGRADED` line. To change a shared rule, change it in `fleet-ops` and release a new version. A local edit makes the check fail.

## Fix the process, not the artifact

Hunter (2026-12-05)

> "Fleet ops - "fix the process, not the artifact"
> Each repo is responsible for creating and managing certain artifacts.  In gacha, that is source code, tests, and an iOS app.  In Content mine, that is my generated content, and my usage of it.  In offload, it is an application supporting those.
>
> In each of these repos, we have workflows and processes to support these.  We should use and iterate upon those processes to get results that will reach approval.  Agents (or worse, orchestrators) bypassing processes to achieve results only gets us a one-off success that then immediately regresses.  Fix the system, fix the process, not the tactical artifact."

Get results through the repo's own workflow. When the workflow fails, fix the workflow and record the fix, then run the work through it again.

## Stage 3 review

- Stage 3 uses OMP. Choose the reviewer by the actual author family: `@review-codex` for Codex work, `@review-claude` for Claude work, either for Gemini work. Check the pin with `fleet_launch.py --role <alias>`. Give the reviewer the Item Brief path and the exact candidate SHA. Send post-review edits through Stage 3 again. "Escalate independent review after 2 rounds unless clearly converging" (Hunter, 2026-12-02).
- An `anthropic-api/` pin bills API credits. Use the subscription pins.
- Triage each finding by risk, probability, and reversibility. Check a proposed blocker against the code or source before you ask for rework. "don't nitpick on easily reversible decisions or problems that are easily rectified. The negative outcome (risk) of the problem as well as the liklihood (probability) should be used to assess whether a change is warranted." (Hunter, 2026-12-03).

## Cited proof

Workers and reviewers pass this gate before line-level polish. "Is there cited proof (traced live code path, executed test, or verified third-party source) that this approach works in reality and solves the actual owner problem, or is the premise flawed?" (Hunter, 2026-12-03).

## Owner attribution

"No agent may add a 'never / must not' rule, disable an existing working tool or workflow lane, reclassify agent work as 'owner-only', introduce a new mandatory ceremony/gate/token, or withdraw an owner question via 'agent's reading' without quoting Hunter's exact words and date." (Hunter, 2026-11-29).

Check policy changes with `python3 .agents/skills/fleet/scripts/check_policy_fences.py --base origin/<default> --head HEAD`.

## Launch custody and routing

- Explicit path (default): `python3 .agents/skills/fleet/scripts/fleet_launch.py --task <type>` prints the agent, model, effort, and custody record from `routing.json`. Launch with them; see [routing](references/routing.md).
- Alias path: `fleet_launch.py --role <alias>` compares the launch account pin with the bundle. On a `DEGRADED` line, report it and launch by the explicit path. Sync first if the repo is behind; else ask the `fleet-ops` Tier-2 to apply the pin.
- Put the launch record in the dispatch spec, receipt, and Chain of Custody. "Models do not have access to their effort levels. When a orchestrator kicks off a session, the effort level associated with it should be recorded so we can capture it." (Hunter, 2026-12-04).
- The `fleet-ops` Tier-2 writes OMP role pins with `tools/fleet_pins.py` from the released `routing.json`. "Call 1 — Approve Option 1" (Hunter, 2026-12-05).

## Reports and Chain of Custody

- Write internal docs, specs, and agent mail in ASD-STE100. Write external copy in the audience's language with Hunter's voice.
- Open each report, audit, or policy draft with a **Why this matters** line. End with **Chain of Custody**: Author (agent, actual model, launch effort), Dispatcher, Cross-Family Reviewer (model, effort, verdict), and Final `agy` Editorial Pass (model, effort; terse, clear, readable, or `fleet-ops` trial custody check). "I'd like to know the agent chain of custody for documents like this.  Clearly review on this was insufficient." (Hunter, 2026-12-02).

## Links

Reference artifacts by repo-relative path or by Review Hub link. For an artifact in another repo, name the repo and its repo-relative path. Use no local file URIs. "stop using raw github links." (Hunter, 2026-12-03).

## DEGRADED lines

Report each Offload, bundle, routing, or tool `DEGRADED` line verbatim, with its reason. "for ANY software, if it's degraded, I need to know" (Hunter, 2026-11-10).

## Fetch before work

Run `git fetch origin` before you work in or review from a repo. Fast-forward a clean checkout. Branch from the current `origin/<default>`. "Let's ensure that repos stay up to date when we prepare to use them." (Hunter, 2026-12-03).

## Ops signals

On the launch host, a Tier-2 sends a one-way signal for finished work, an empty queue, a ready review batch, or an owner blocker. Preview `python3 <fleet-ops>/tools/ops_signal.py --trigger <trigger> --key <key> --summary <text> --unlocks <text> --review-path <route> --receipt-dir <dir> --wake-id <id> --dry-run`, then use `--send`. "Notifications will not wake me up. Send me notifications when major things occur, like running out of work." (Hunter, 2026-12-04).

## More rules

[Owner boundary](references/owner-boundary.md). [Kaizen](references/kaizen.md). [Orchestration](references/orchestration.md).
