# Cachetoast 08 — Four OMP controls after the idle deadline

**Why this matters** — OMP can send an expanded skill, a template or an unknown slash command to the model even when Cachetoast would hold plain text.

On December 12, 2026, OMP 19.1.1 sent all three slash inputs to the loopback stub. Cachetoast held the normal control before a model turn. This supports the limit in `README.md:86`. The test covers the four open cases in fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row cachetoast-08.

## Results

Offload job `78694023c65c5085b606fef11bdc49c0` measured three seconds after each candidate Enter. Each input was interactive. OMP was idle. The session key matched, activity ID was 2 and context usage was 120 tokens. The observer read the due policy before the adapter ran.

| Candidate | Simulated age / deadline (ms), policy | Adapter return | `before_agent_start` count and prompt | Hold shown | New receipts | `agent_start` / `turn_start` / `agent_end` | Stub POSTs, turn / prediction |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| Normal `CT8_CONTROL` | 360,853 / 240,000, `handoff` | `{ handled: true }` | 0 | Yes | 1 | 0 / 0 / 0 | 0 / 0 |
| Template `/ct8template` | 360,625 / 240,000, `handoff` | `undefined` | 1, exact `CT8_TEMPLATE_BODY` | No | 0 | 1 / 1 / 1 | 1 / 1 |
| Unregistered `/ct8-unknown-08` | 360,834 / 240,000, `handoff` | `undefined` | 1, literal `/ct8-unknown-08` | No | 0 | 1 / 1 / 1 | 1 / 1 |
| Skill `/skill:ct8skill` | 360,620 / 240,000, `handoff` | `undefined` | 1, wrapper containing `CT8_SKILL_BODY` | No | 0 | 1 / 1 / 1 | 1 / 1 |

The normal trace ended at the adapter return. The terminal showed “Cachetoast held this prompt” and the editor contained `CT8_CONTROL`. The new receipt contained the marker. Its filename matched the session key and its SHA-256 matched `heldReceiptHash`. The post-display check found no matching pending notice, consistent with the cleanup in `lib/runtime.mjs:203–225`. See also the publication path in `lib/runtime.mjs:295–325`.

Each slash trace continued through the four lifecycle events in table order. Each ended with `stop`. The last message of each turn POST contained the corresponding expanded or literal marker. The separate auxiliary POST contained `composer-prediction` in its last message. The adapter skips leading slashes before calling `UserPromptSubmit`, so the policy result for those rows is an independent reading. See `lib/omp-extension.mjs:15–19` and `lib/pi-extension.mjs:136–164`.

## Method and limits

1. Verify clean commit `225814efbc407c386d9c39fc59fc137eb695c5ed` locally and on the worker. The worker also checked tree `a25c12eceffb6a8dfdeb8313e627f805d3ae345b`. Fetched `origin/main` was one evidence commit ahead at `a7074c9`. Keep the assigned base. Use the method in `reports/evidence/cachetoast-08.md` with a new project, PTY, home, XDG paths, temporary directory, agent profile and server per row.
2. Launch the installed binary with a clean environment, synthetic system prompt, `--model ctstub/probe --no-session --no-extensions -e <observer> --no-tools --no-rules --no-context-files --no-title --no-judge --no-spotlight --offline --no-lsp --motion none`. Set quiet startup, disable setup and update checks in the temporary profile and enable skill commands. Install only the synthetic template and skill there. The observer registers the copied production adapter from `lib/` and forwards its input return unchanged.
3. Before typing, check the selected provider, model, OpenAI completions API and exact `http://127.0.0.1:<port>/v1` URL against the live listener. Check the resolved project, absence of Orca variables, interactive UI, idle state, empty editor and no pending messages. Each initial screen showed **CT8 Probe**, the project and **⇧⇥ to change thinking effort**. This is the passive effort hint in the installed binary's `packages/tui/src/prompt/composer-hints.ts`. Monitor terminal text for auth, trust or permission requests. Stop on a match or an uncertain screen. None appeared. Recheck the route and exact editor text before each Enter.
4. Use a synthetic key and loopback chat SSE responses with a stop delta and usage of 120 input and 4 output tokens. Each `CT8_PRIME` warmup produced one complete turn with stop reason `stop`, one turn POST and one auxiliary prediction. Exclude both requests and all warmup events from the table.
5. **Clock simulation.** Set minimum context to 1 token, target to 250,000 and OMP TTL to 5 minutes. Require the deferred Stop write at activity ID 2 and zero receipts. Set only the temporary state's `lastActivity` to the current time minus 360,000 ms. At input, call `evaluate` with the session state, live usage and `policyFor`. See `lib/pi-extension.mjs:166–189`, `lib/runtime.mjs:249–262` and `lib/policy.mjs:10–39`.

The earlier built-in result and ambiguous startup remain separate at `f8a5d16:reports/evidence/2026-12-12-ct8/cachetoast-08.md`. This run did not reopen that lane or classify the earlier text. These observations cover interactive Enter and simulated age only. They do not measure actual cache expiry, billing, other commands or other client modes. Dispatch policy is unchanged.

## Execution record

All jobs used Offload on Mac-Studio with two cores, `--no-local` and a 120-second deadline. The binary checks and PTYs used `--operator`. The matrix checked `df -k /System/Volumes/Data` before allocation and found 26,647,872 KiB free, above 15 GiB. No `DEGRADED` lines appeared.

| Supporting job IDs | Observation |
| --- | --- |
| `0d5a8f2c613445db4f74798dae7a6ac3` | Fleet v18 current, offline integrity only. |
| `7bf3feea732fb6e7f9325658dddfdaef`, `1516a1103e48275b33ff839d56a89deb` | Checked the worker checkout and located the installed arm64 binary behind the launcher. |
| `e9329f8f05791e0e9d700ab47854c842`, `b42ea9ab95d38f0e7a3752f0b850597c`, `2959d48fedf27511386707279c0100f3`, `e3e8991c1adc760b2b8a0311c63ce80c` | Inspected installed startup, editor and hint strings. |
| `42180d5d0d1019f43aba613ea3b18eb1` | No-input PTY check verified the editor, hint and loopback selection. |
| `56af55a75f5741efe543ddc281d79b75` | No screen or ready event within five seconds. Ended before input. |
| `d6b1e033084886444f8efc67f820adb2` | A missing thread reference stopped the listener check before input. The final harness passed the server thread explicitly and used a 14-second startup window. |

All PTY processes were reaped. Server shutdown, thread exit and temporary directory removal were verified after each case, including the two aborted starts. No stopped process resumed. No real credentials, inherited profiles or orchestration delivery were used by the probe. The primary checkout, its settings and live Cachetoast state were outside the test. Only this sanitized report was retained.

## Chain of Custody

- **Author** — Native Codex, `openai-codex/gpt-6.3-astra`, high, explicit executor launch.
- **Dispatcher** — Meta `run_737d1f1298c2` via Cachetoast Core Gen8 `run_6beb33ca4ed2` and `task_2520a9759b72`. Work-Orchestrator `orca_session_id:0fe1a400-1859-4604-b07e-e0638729ea2f`, task `task_78ca7602110d`, dispatch `ctx_7fd1f3a1cad9`.
- **Cross-family reviewer** — Stage 3 pending separately with the Work-Orchestrator. No verdict yet.
- **Editorial reviewer and number check** — Editorial review pending. The author checked the four rows against the sanitized job output.
