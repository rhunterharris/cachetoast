---
name: fleet
description: Shared fleet rules. Read before dispatch, review, landing, or owner reports. Covers cited proof, owner attribution, launch custody, routing, and ops signals.
---

# Fleet rules (bundle v16)

Change shared rules in `fleet-ops`; keep repo rules in `AGENTS.md`. `python3 .agents/skills/fleet/scripts/fleet_check.py` checks this copy; local edits fail.

## Fix the process, not the artifact

Hunter (2026-12-05)

> "Fleet ops - "fix the process, not the artifact"
> Each repo is responsible for creating and managing certain artifacts.  In gacha, that is source code, tests, and an iOS app.  In Content mine, that is my generated content, and my usage of it.  In offload, it is an application supporting those.
>
> In each of these repos, we have workflows and processes to support these.  We should use and iterate upon those processes to get results that will reach approval.  Agents (or worse, orchestrators) bypassing processes to achieve results only gets us a one-off success that then immediately regresses.  Fix the system, fix the process, not the tactical artifact."

Get results through the repo's own workflow. When it fails, fix the workflow, record the fix, and rerun the work through it.

## Owner necessity (2026-12-09)

Per Hunter's 2026-12-09 ruling, agent-doable steps are not owner action. Before a technical step goes to him, name its hard boundary from the [owner boundary](references/owner-boundary.md) list, such as `sudo` or two-factor consent. With none, the Work-Orchestrator finishes the step; a Core Repo-Orchestrator returns it there and Meta returns it to the Core, not the Inbox. An invented caution is no boundary. Decisions on copy, strategy, structure, outbound sends, and requested deliverables keep their route.

He also ruled that disruptive maintenance of his interactive tools runs only while he is away: at night, after a fresh on-target admission and owner-idle check.

## Review scopes (2026-12-09)

Orchestrators orchestrate; separate review agents review, near the worker. Work scope: "did we do the work?" Repo: "does this cleanly fit into the repo?" Fleet: "is this presentable for the inbox?" (Hunter, 2026-12-09).

## Stage 3 review

- Stage 3 uses OMP. Choose the reviewer by the actual author family: `@review-codex` for Codex work, `@review-claude` for Claude work, either for Gemini work. Give it the Item Brief path and exact candidate SHA. Send post-review edits through Stage 3 again. Escalate after 2 rounds unless clearly converging (Hunter, 2026-12-02).
- An `anthropic-api/` pin bills API credits; use subscription pins.
- In every review (Stage 3, editorial, security, process), triage each finding by risk, probability, reversibility, and action cost against benefit; Hunter ruled on 2026-12-09 that action has cost. Check a proposed blocker against the real payload, code, or source. A high-cost, low-benefit action is a note, not a blocker. Let easy-to-reverse choices pass (Hunter, 2026-12-03).

## Cited proof

Before line-level polish, workers and reviewers need cited proof (traced live code path, executed test, or verified third-party source) that the approach works and solves the actual owner problem (Hunter, 2026-12-03).

## Owner attribution

"No agent may add a 'never / must not' rule, disable an existing working tool or workflow lane, reclassify agent work as 'owner-only', introduce a new mandatory ceremony/gate/token, or withdraw an owner question via 'agent's reading' without quoting Hunter's exact words and date." (Hunter, 2026-11-29).

Check policy changes: `python3 .agents/skills/fleet/scripts/check_policy_fences.py --base origin/<default> --head HEAD`.

## Launch custody and routing

- Explicit path (default): `python3 .agents/skills/fleet/scripts/fleet_launch.py --task <type>` prints the agent, model, effort, and custody record from `routing.json`. See [routing](references/routing.md).
- Alias path: `fleet_launch.py --role <alias>` checks the launch account pin against the bundle. On `DEGRADED`, report it and use the explicit path. Sync first if behind; else ask the `fleet-ops` Tier-2 to apply the pin.
- Put the launch record, with effort, in the dispatch spec, receipt, and Chain of Custody (Hunter, 2026-12-04).
- The `fleet-ops` Tier-2 writes OMP role pins with `tools/fleet_pins.py` from the released `routing.json` (Hunter, 2026-12-05).

## Reports and Chain of Custody

- Record each `DEGRADED` line and its reason; route agent repairs to the owning Core.
- Write internal docs, specs, and agent mail in ASD-STE100; external copy in the audience's language and Hunter's voice.
- Open each report, audit, or policy draft with a **Why this matters** line. End with **Chain of Custody**: Author (agent, actual model, launch effort), Dispatcher, Cross-Family Reviewer (model, effort, verdict), and editorial reviewer (model, effort; terse, clear, readable, or trial custody check), and any changed-number re-check (Hunter, 2026-12-02).

## Links and fetch

Cite artifacts by repo-relative path or Review Hub link; for another repo, name it and the path. No local file URIs or raw GitHub links. When ready work starts, run `git fetch origin` before work or review; fast-forward a clean checkout and branch from `origin/<default>` (Hunter, 2026-12-03).

## Ops signals

Orca's Studio precheck wakes Meta only for work. Core owns its SCOPE and Item Brief queue; when empty, maintain tests, reliability, or debt.

From the launch host, Tier-2 signals shift handoffs, major milestones, ready review batches, an empty queue, quota pauses, and owner blockers. Preview with `python3 <fleet-ops>/tools/ops_signal.py --trigger <trigger> --key <key> --summary <text> --unlocks <text> --review-path <route> --receipt-dir <dir> --wake-id <id> --dry-run`, then `--send`.

## More rules

[Owner boundary](references/owner-boundary.md). [Kaizen](references/kaizen.md). [Orchestration](references/orchestration.md). [Named reader and review scopes](references/named-reader.md).
