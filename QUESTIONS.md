# Questions

**q1. How long should Orca handoff receipts outlive their hold?** After a session resumes normal activity, its Orca receipts (`.cachetoast/handoffs/<key>.md`) stay for `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` so a coordinator can still load them, then the session's next normal hook deletes them. A session that never runs again keeps them until uninstall.
- Options: (a) 24 hours; (b) a shorter window such as 1 hour; (c) a configurable value.
- **R:** (a). Covers an overnight coordinator gap without keeping conversation excerpts for long.
- Proceeded on (a) (2026-12-06); to undo: change `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` and its README sentence.

**q2. The checkout config set `core.hooksPath` to `.githooks`, but the repo has no `.githooks` directory. Install a commit guard there, or unset the setting?** Git found no hook directory, so no hook ever ran, and the fleet health check reported the missing directory as degraded. Nothing in the repo history, docs, or CI records why the setting exists. It looks copied from a sibling repo that does keep a `.githooks` guard.
- Options: (a) unset `core.hooksPath` in the shared checkout config; (b) add a `.githooks` pre-commit wrapper for the shared staged-content guard.
- **R:** (a). Option (b) adds a mandatory gate that fails any commit in a checkout that sets the hook path without the shared guard installed, which would break outside contributors who copy that setting in this public repo, and no scan terms exist here to run it against. CI and `npm run check` already cover the repo.
- Proceeded on (a) (2026-12-06); to undo: run `git config core.hooksPath .githooks` in the shared checkout to restore the old value, or add a `.githooks` directory first if option (b) is wanted.

**q3. Should Cachetoast escalate to Orca for OMP sessions that run as `omp acp`?** ACP mode never sends the extension `input` event, so no prompt hold is possible there (`docs/omp-support-design.md`). Interactive and rpc OMP sessions get the hold and the Orca escalation. ACP sessions get idle compaction only.
- Options: (a) idle compaction only in ACP, state the limit in the README; (b) an advisory escalation from `before_agent_start` and the idle timer when compaction is skipped or fails, with no held prompt and weaker receipt semantics.
- **R:** (a). Option (b) relies on an ACP code path that no one has traced live, and its receipt semantics differ from Claude Code and Codex.
- Proceeded on (a) (2026-12-06); to undo: implement (b) as written in the follow-up Item Brief `omp-acp-advisory-escalation`.

**q4. Where do the three fleet core-orchestrator hook entries live in `.claude/settings.json`?** The bundle ships `.agents/skills/fleet/scripts/core_orch_hooks.py`. It acts only when the project directory name contains `-core-orch-`, and stays silent elsewhere. Claude Code needs three entries for it: `SessionStart`; `PreToolUse` on `Edit|Write|NotebookEdit`; `PostToolUse` on `Bash|Read`. Git tracked no `.claude/settings.json`. The shared checkout has an untracked one written by `cachetoast install`.
- Options: (a) track `.claude/settings.json` with only the three entries, copied from fleet-ops; (b) merge the entries into the untracked checkout-local file only.
- **R:** (a). A tracked file reaches new `*-core-orch-*` worktrees. The entries are inert in other directories. Cachetoast keeps these entries and restores the tracked file on uninstall.
- For an earlier installation, use the [checkout migration in the README](README.md#migrate-a-checkout-with-untracked-claude-settings). `update` migrates the manifest.
- Proceeded on (a) (2026-12-07); to undo: in each checkout run `git rm --cached .claude/settings.json`, check with `git status --short` that the staged deletion is the only staged change, then run plain `git commit` with no path argument (a path argument would commit the working-tree copy). This keeps the local file, which returns to an untracked state. In a checkout with an earlier Cachetoast install, also restore the manifest `original` for that file to the value saved before migration.

**q5. Where do Cachetoast's managed Claude hooks live: `.claude/settings.json` (owned-part compare) or `.claude/settings.local.json`?**
- Options: (a) keep `.claude/settings.json` with owned-part comparison; (b) use `.claude/settings.local.json`.
- **R:** (a). Claude Code merges hooks across scopes, and committed project settings reach teammates. Claude Code also writes the local file, which can override project values and needs an ignore entry if created by hand. [Hooks reference](https://code.claude.com/docs/en/hooks#hook-locations), [settings reference](https://code.claude.com/docs/en/settings#keep-personal-settings-out-of-a-repository).
- Proceeded on (a) (2026-12-07); to undo: design a follow-up that moves the owned hooks to `.claude/settings.local.json`, updates the manifest entry and restore data for each affected path, and leaves foreign hooks in place.
