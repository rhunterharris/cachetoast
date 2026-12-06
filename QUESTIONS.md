# Questions

**q1. How long should Orca handoff receipts outlive their hold?** After a session resumes normal activity, its Orca receipts (`.cachetoast/handoffs/<key>.md`) stay for `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` so a coordinator can still load them, then the session's next normal hook deletes them. A session that never runs again keeps them until uninstall.
- Options: (a) 24 hours; (b) a shorter window such as 1 hour; (c) a configurable value.
- **R:** (a). Covers an overnight coordinator gap without keeping conversation excerpts for long.
- Proceeded on (a) (2026-12-06); to undo: change `RECEIPT_RETENTION_MS` in `lib/runtime.mjs` and its README sentence.
