# Cachetoast-05 · Interactive OMP hold and keyed handoff · 2026-12-12

**Why this matters** — After a long idle period, the first prompt can start a costly turn. The user needs to see the hold and recover the exact request in a new terminal before sending it.

**Passed on OMP 19.1.1.** In Mac-Studio job `32347bf4`, Cachetoast held the first due input before model start. The predecessor restored `CT8_HELD_W2K9` in its editor. A fresh OMP process in another PTY loaded the full 747-character receipt with `/cachetoast-handoff KEY`. Both drafts remained unsent through the final readback.

## Observations

| Phase | Terminal and editor | OMP events and loopback traffic |
| --- | --- | --- |
| Prime and idle | The predecessor opened with a blank editor. Enter sent `CT8_PRIME_M7F4`. The terminal and Cachetoast Stop evidence both showed `CT8_REPLY_B4N6`. Stop recorded activity 2 and 1,200 context tokens. The editor was blank before the next input. | One each of `session_start`, `input`, `before_agent_start`, `agent_start`, `turn_start`, `turn_end`, `agent_end`, in order. The stub counted 9 POSTs one second after the turn and 10 by the end of idle. |
| First due Enter | Interactive input arrived 302.677 s after Stop. Cachetoast recorded the hold at 302.679 s. The PTY showed “Cachetoast held this prompt!”, the keyed command and the marker. The editor matched the marker exactly. The displayed key matched the state and receipt filenames. The receipt had the exact marker as the pending continuation request. | One `input` with OMP idle and 1,200 tokens. No later lifecycle event on the predecessor and no new POST through the final check, 13.226 s after input. |
| Fresh keyed command | The second process had a distinct PID, PTY, OMP session ID, home and empty session directory. Its editor started blank. Enter sent only the command copied from the hold notice. The terminal showed the review notice and the marker. The editor matched the entire UTF-8 receipt, including the final newline. | One `session_start` and one interactive `input` with OMP idle. No model-start or turn events and no POST through 5.137 s after command input. The predecessor still held the marker. Activity stayed at 2 and the receipt was unchanged. |

The stub received all 10 POSTs at `/v1/chat/completions` before the due submission. Three bodies contained the prime. One last message contained `composer-prediction`. These counts can overlap. No body contained the held marker or handoff command. The prime demonstrated that both the lifecycle observer and request counter could detect traffic. No `before_agent_start`, `agent_start`, `turn_start`, `turn_end`, `agent_end` or compaction event occurred in either session from the due input through readback.

## Reproduction and scope

1. Use Cachetoast 0.1.2 at `225814efbc407c386d9c39fc59fc137eb695c5ed`. After fetching origin, both the assigned branch and `origin/main` pointed there. The assigned worktree and the detached execution checkout were clean. Use Node.js v26.12.1 and the installed OMP 19.1.1 binary. Run `git init -q` in a disposable project and `node <checkout>/bin/cachetoast.mjs init --repo <project> --provider omp --omp-cache-ttl 5m --min-context-tokens 100000` with a temporary home. The installed runtime library files matched the checkout byte for byte.
2. Use a separate temporary `HOME`, `PI_CODING_AGENT_DIR`, config, temp and session directory per process in the same project. Start with an empty environment and supply only these paths, PATH, terminal, locale and observer pipe. Configure a single `ctstub/probe` model in each `models.yml` with `openai-completions`, a dummy key, a 128,000-token context, a 1,024-token output cap and a loopback URL on an ephemeral port. Serve a synthetic content delta, stop delta, usage of 1,200 prompt and 12 completion tokens, then `[DONE]`. In these profiles set `startup.setupWizard`, `startup.checkUpdate`, `update.auto`, `compaction.enabled` and `compaction.idleEnabled` to false.
3. Launch both clients interactively as below. Register the read-only observer first. Record lifecycle events and compare `ctx.ui.getEditorText()` at 100 ms intervals with the submitted marker and saved receipt. Check the PTY text separately. Use one Enter per input. Start the successor only after observing the hold. Keep the predecessor open during the successor check.

```sh
omp --offline --no-skills --no-context-files --no-rules --no-title --no-judge \
  --no-spotlight --no-lsp --no-tools --no-prewalk --motion none --no-extensions \
  -e "$observer" -e .omp/extensions/cachetoast.ts --session-dir "$sessions" \
  --model ctstub/probe --system-prompt 'Synthetic CT8 test only.'
```

4. Set the project-local OMP TTL to 5 minutes. Keep the 100,000-token minimum during real idle so the small prime does not arm Cachetoast compaction. Wait to Stop time plus 302 seconds. Verify unchanged activity time, no compaction and no prior receipt. Lower only the disposable project's minimum to 1 token immediately before the first due input. No clock, transcript or activity timestamp was simulated or edited.

The roadmap criterion is in fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-05`. This run follows the threshold method in `reports/evidence/cachetoast-05.md`. The 240-second deadline and size test come from `lib/policy.mjs:10–39` and the timer eligibility check from `lib/idle.mjs:6–14`. The deferred Stop and input handler are in `lib/pi-extension.mjs:136–188`. Receipt creation is in `lib/runtime.mjs:288–325`. The keyed branch reads the receipt and fills the current editor in `lib/omp-extension.mjs:21–35` and `lib/pi-extension.mjs:51–54`.

The client, adapter, PTYs and elapsed time were real. The model and usage were synthetic. This checks interactive recovery under a controlled threshold change. It does not establish provider cache expiry, billing, native compaction, Orca delivery, RPC or ACP behavior. The probe had no Orca routing variables, real credentials or owner data. No trust, permission or authentication prompt appeared. Both processes were reaped, the server closed and the temporary tree was removed. The primary checkout and owner settings were untouched.

## Offload record

All jobs used `offload exec --require hostname=Mac-Studio --no-local --cores 2 --timeout <duration>`. The fleet and discovery jobs used 120 s or 4 min, operator preflights 5 min and the PTY run 10 min. No job emitted a `DEGRADED` line.

| Job | Result |
| --- | --- |
| `acebb656` | Fleet bundle v18 current, offline integrity only. Data volume free space was 27,795,184 KiB. |
| `de4cde81`, `b3516415`, `ea8862ad` | The isolated worker lacked OMP on PATH. Its account could not access the harness target. No client session ran on this route. |
| `e676ee39`, `d065f4e5` | The operator PATH shim looked for Offload inside the temporary home and exited 126. The installed binary invoked directly returned `omp/19.1.1`. |
| `32347bf4` | Operator job with disposable profiles. Before setup, `df -k /System/Volumes/Data` showed 25,261,528 KiB available, above 15 GiB. The clean SHA check, interactive probe and cleanup passed. |

## Chain of Custody

- Author — Native Codex executor, `openai-codex/gpt-6.3-astra`, high effort, explicit Meta assignment.
- Dispatcher — Meta `run_737d1f1298c2` via Cachetoast Core Gen8 `run_6beb33ca4ed2`, parent task `task_2520a9759b72`, Work-Orchestrator task `task_0d38e0bd9b35`, dispatch `ctx_7ffdda9324e3`.
- Cross-family reviewer — Stage 3 is separate with the Work-Orchestrator. Model, effort and verdict pending.
- Editorial reviewer — Pending with the Work-Orchestrator. No editorial verdict in this run.
- Number check — The executor checked timings, counts and editor lengths against job `32347bf4`. Independent re-check pending.
