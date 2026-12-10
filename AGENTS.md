# Cachetoast

Cachetoast is an MIT-licensed CLI, plugin, and hooks package for Node.js 22+ on macOS and Linux. It schedules idle compaction for Claude Code and Pi and offers session handoffs for Claude Code, Pi, and Codex.

- Keep zero runtime dependencies and keep provider adapters separate from shared policy. Keep deterministic hooks local and model-free. Read provider transcripts without editing them. Keep credentials out of Cachetoast storage. Use synthetic transcripts in tests and keep real customer conversations out of the repo.
- Warn and let the prompt continue on Cachetoast errors. Describe native compaction and deterministic handoff extraction separately. State support limits and avoid cache-hit or quota guarantees.
- Run `npm run check` for the CLI syntax check and full suite, or `npm test` for the suite alone. Run `npm run demo`. Test changes to config merging, timing, context-size gating, and hook contracts. CI runs the suite, demo, and `npm pack --dry-run` on Node.js 22 and 24 on macOS and Linux.
- Land reviewed work on `main`. Before release, confirm current provider docs, hooks, and native compaction controls. Update the dated behavior report. Test on supported Node.js versions and POSIX platforms. Test prompt guards through trusted hooks in each supported client before claiming end-to-end support.
- Check package name availability, publisher metadata, version, and license. Use `npm pack --dry-run` to verify the package excludes state, credentials, customer transcripts, and local scratch files. Review the archive locally before npm publication or making the GitHub repo public.

See [README.md](README.md) for user workflows and [CONTRIBUTING.md](CONTRIBUTING.md) for contributor and release instructions.

> Owner, 2026-11-29: *"No agent may add a 'never / must not' rule, disable an existing working tool or workflow lane, reclassify agent work as 'owner-only', introduce a new mandatory ceremony/gate/token, or withdraw an owner question via 'agent's reading' without quoting Hunter's exact words and date."*

<!-- fleet:begin v16 -->
## Fleet rules (shared bundle v16)

Shared fleet rules are in `.agents/skills/fleet/SKILL.md`. Read them before you dispatch, review, land, or write an owner report.
First run `python3 .agents/skills/fleet/scripts/fleet_check.py` and report each `DEGRADED` line.
<!-- fleet:end -->
