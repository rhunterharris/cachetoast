# Questions

**q1. How long should Orca handoff receipts outlive their hold?** After a session resumes normal activity, its Orca receipts (`.cachetoast/handoffs/<key>.md`) stay for `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` so a coordinator can still load them, then the session's next normal hook deletes them. A session that never runs again keeps them until uninstall.
- Options: (a) 24 hours; (b) a shorter window such as 1 hour; (c) a configurable value.
- **R:** (a). Covers an overnight coordinator gap without keeping conversation excerpts for long.
- Proceeded on (a) (2026-12-06); to undo: change `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` and its README sentence.

**q2. The checkout config set `core.hooksPath` to `.githooks`, but the repo has no `.githooks` directory. Install a commit guard there, or unset the setting?** Git found no hook directory, so no hook ever ran, and the fleet health check reported the missing directory as degraded. Nothing in the repo history, docs, or CI records why the setting exists. It looks copied from a sibling repo that does keep a `.githooks` guard.
- Options: (a) unset `core.hooksPath` in the shared checkout config; (b) add a `.githooks` pre-commit wrapper for the shared staged-content guard.
- **R:** (a). Option (b) adds a mandatory gate that fails any commit on a machine without the shared guard installed, which breaks outside contributors to this public repo, and no scan terms exist here to run it against. CI and `npm run check` already cover the repo.
- Proceeded on (a) (2026-12-06); to undo: run `git config core.hooksPath .githooks` in the shared checkout to restore the old value, or add a `.githooks` directory first if option (b) is wanted.

**q3. Should Cachetoast escalate to Orca for OMP sessions that run as `omp acp`?** ACP mode never sends the extension `input` event, so no prompt hold is possible there (`docs/omp-support-design.md`). Interactive and rpc OMP sessions get the hold and the Orca escalation. ACP sessions get idle compaction only.
- Options: (a) idle compaction only in ACP, state the limit in the README; (b) an advisory escalation from `before_agent_start` and the idle timer when compaction is skipped or fails, with no held prompt and weaker receipt semantics.
- **R:** (a). Option (b) relies on an ACP code path that no one has traced live, and its receipt semantics differ from Claude Code and Codex.
- Proceeded on (a) (2026-12-06); to undo: implement (b) as written in the follow-up Item Brief `omp-acp-advisory-escalation`.
