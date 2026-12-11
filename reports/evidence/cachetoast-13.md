# Cachetoast release verification for the initial candidate

**Why this matters** — The release checklist calls for tests on supported Node.js versions and operating systems, plus a local inspection of the npm archive.

Candidate `8318b83f0936fc6dd28dcebb66fa8690330fd68e`, package `cachetoast@0.1.2`. The results below cover this commit. The final assembled candidate needs its own verification. See `CONTRIBUTING.md` and Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-13`.

## Node.js and operating system matrix

The GitHub Actions `tests` workflow passed on all four combinations in main-branch run `48689645795`, attempt 1, on 2026-12-11 UTC. Each job log records checkout of the full candidate SHA, the runner OS, and the Node.js and npm versions. The job API confirms the outcomes of steps 5–7.

| GitHub job ID | Runner OS | Node.js | npm | `npm test` | `npm run demo` | `npm pack --dry-run` |
| --- | --- | --- | --- | --- | --- | --- |
| `149661423635` | macOS 26.7.3, arm64 | 22.23.5 | 10.9.9 | 103 passed | Pass | Pass |
| `149661423148` | macOS 26.7.2, arm64 | 24.22.3 | 11.19.1 | 103 passed | Pass | Pass |
| `149661423788` | Ubuntu 26.04.1 LTS | 22.23.5 | 10.9.9 | 103 passed | Pass | Pass |
| `149661423584` | Ubuntu 26.04.1 LTS | 24.22.3 | 11.19.1 | 103 passed | Pass | Pass |

Every dry run listed 18 files. The Fleet v16 integrity check also passed in every job. GitHub warned that the checkout and setup actions target the deprecated Node 20 action runtime and ran them under Node 24. The setup logs confirm the project Node versions in the table.

To reproduce the CI lookup, run `gh run view 48689645795 --repo rhunterharris/cachetoast --job JOB_ID --log` with a job ID from the table. The workflow definition is `.github/workflows/test.yml` at the candidate.

## Materialized npm archive

Offload built `cachetoast-0.1.2.tgz` from a fresh extraction of the candidate's Git archive with macOS 27.0.1 arm64, Node.js 26.12.1, and npm 11.20.0. The executor copied it back, extracted it locally, and verified its contents. These tool versions apply to archive inspection. The table above gives the release matrix.

- **Archive SHA-256** `ee14318eb2489e9b83bddd9ed173a342f062bacedbecf8f786c4aace5fb80bc4`. All 18 regular files matched the candidate byte for byte. The payload includes `package.json`, `bin/cachetoast.mjs`, ten library modules, the two docs below, `examples/demo.mjs`, `README.md`, `CONTRIBUTING.md`, and `LICENSE`.
- **Runtime** The archive contained the CLI, the public export `lib/policy.mjs`, and all relative import targets. An offline install from the archive passed package-name import, CLI and adapter smoke tests, synthetic Claude and Codex hook checks, and the packaged demo.
- **Excluded content** Inspection found no packaged state or saved handoffs, credential files, real transcripts, or loose scratch files. A scan of the shipped contents found no matches for the credential patterns checked. Transcript-related content consists of parser code, a synthetic demo, and synthetic probe excerpts in the design note.
- **Distribution finding** The `docs` allowlist ships both `docs/research.md` and `docs/omp-support-design.md`. The latter includes phase-one implementation and review notes that npm consumers would receive. Review its inclusion before distribution. This verification receipt lives under `reports/`, outside the candidate's npm allowlist.

## Chain of Custody

- Author and executor dispatcher — Codex `openai-codex/gpt-6.2-sol`, medium effort. Matrix verification and archive inspection were separate Orca executor dispatches with the same model and effort.
- Work-Orchestrator dispatcher — Cachetoast Core Repo-Orchestrator, Gen 6.
- Cross-family Stage 3 — OMP `@review-codex`, Claude Opus 5.5, high. The Orca handoff records the verdict against the receipt commit.
- Editorial review — The Orca handoff records the readability result against the receipt commit.
- Changed numbers — None at first review.
