# Cachetoast 0.1.2 package verification at 225814e

**Why this matters** — All 12 requested CI checks passed on the same commit. The local npm archive contained the expected runtime and no observed leaks. This verifies the package at `225814efbc407c386d9c39fc59fc137eb695c5ed`. Nothing was published.

Scope comes from Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-13`, and [the release checklist](../../CONTRIBUTING.md#release-checklist). The [initial inspection](cachetoast-13.md) covered a different commit. Since then, `lib/storage.mjs` and `docs/research.md` changed in the shipped set.

## GitHub Actions

In `rhunterharris/cachetoast`, [tests](../../.github/workflows/test.yml) run `48935337846`, attempt 1, succeeded on the push to `main` on 2026-12-12 UTC. GitHub reported the full head SHA above. The table gives the conclusions for steps 5, 6 and 7. Every result was available. Step 4, the fleet integrity check, also passed on each runner.

| Runner | Node.js | GitHub job | `npm test` | `npm run demo` | `npm pack --dry-run` |
| --- | --- | --- | --- | --- | --- |
| ubuntu-latest | 22 | 150507181803 | Pass | Pass | Pass |
| ubuntu-latest | 24 | 150507181937 | Pass | Pass | Pass |
| macos-latest | 22 | 150507181928 | Pass | Pass | Pass |
| macos-latest | 24 | 150507181995 | Pass | Pass | Pass |

To check the run and step records, use `gh run view 48935337846 --repo rhunterharris/cachetoast --attempt 1 --json headSha,conclusion,jobs`. The runner and Node.js labels come from the job names. No CI rerun was needed.

## Local archive inspection

Studio Offload job `ae28a5f4ddb41e8076a5ec511edbdccf` ran offline `npm pack --json` in a disposable extraction of `git archive`. The archive commit ID matched the CI head. The Mac had 26,164,280 KiB free on the data volume before extraction, above the 15 GiB floor. The worker used macOS 27.2.1 arm64, Node.js 22.22.1 and npm 10.9.4.

- `cachetoast-0.1.2.tgz` measured 55,577 bytes, or 171,558 bytes unpacked. SHA-256 was `1032bb8dc94853d878ea2fa483c29202bd99a299feafec7b2cf81bf144940a26`.
- The tar listing and npm manifest agreed. All 18 entries were regular files. Every extracted file matched the pinned source byte for byte. The [package manifest](../../package.json) declares the MIT license and no runtime dependencies.
- The executable `bin/cachetoast.mjs` returned help. Importing `cachetoast` resolved the public export `lib/policy.mjs`. The Claude, Pi and OMP modules loaded. The packaged demo recovered its synthetic prompt in the handoff.

| Location | Contents |
| --- | --- |
| Root | `package.json`, `README.md`, `CONTRIBUTING.md`, `LICENSE` |
| `bin/` | `cachetoast.mjs` |
| `lib/` | `claude-mod.mjs`, `idle.mjs`, `install.mjs`, `omp-extension.mjs`, `orca-signal.mjs`, `pi-extension.mjs`, `policy.mjs`, `runtime.mjs`, `storage.mjs`, `transcript.mjs` |
| `examples/` | `demo.mjs` |
| `docs/` | `omp-support-design.md`, `research.md` |

Inspection found no saved state, handoffs, settings, credential files, customer transcripts or scratch files. A scan of all shipped text found no matches for common token prefixes, bearer values, private key headers, credential assignments or local home paths. This pattern check has limited coverage. The transcript parser and synthetic demo are intentional runtime and example files.

**Distribution note** — The allowlist ships [OMP design notes](../../docs/omp-support-design.md) with implementation history and synthetic probe excerpts. [Research](../../docs/research.md) links to repository evidence and tests that the archive omits. Check those documentation choices before distribution. This check leaves live client support, the Studio runtime refresh, the ACP decision and publication outside scope.

## Chain of Custody

- Meta `run_737d1f1298c2` authorized this lane. Cachetoast Core Gen 8 `run_6beb33ca4ed2` dispatched Work-Orchestrator `task_f8c86927c5e1`.
- Author and archive inspection — native Codex `openai-codex/gpt-6.3-astra`, high. The CI executor used the same model and effort in Orca dispatch `ctx_c6d83edca1aa`. The Work-Orchestrator independently checked the GitHub step records.
- Cross-family Stage 3 and named reader — Studio OMP `@review-codex`, `anthropic/claude-opus-5-5`, high. Separate readability check — native Codex `openai-codex/gpt-6.3-astra`, high. The Orca handoff records the exact evidence commit, actual reviewers, verdicts and any changed-number checks.
