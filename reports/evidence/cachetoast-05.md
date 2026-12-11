# cachetoast-05 interactive OMP evidence

**Why this matters** — The Orca pane check depends on proof that interactive OMP blocks the first due prompt before a model turn and can load its receipt into a fresh session.

## Result

**Cachetoast-05 passed on the local Orca terminal route on December 11, 2026.** OMP 19.1.1 held the first due input before the model turn, restored the original input in the predecessor editor, and loaded the exact keyed receipt into the editor of a distinct fresh session. The successor draft remained unsent. This run covers the interactive OMP hold and handoff for -05. Confirmed Orca message delivery belongs to -07.

## Local acceptance evidence

| Step | Observation |
| --- | --- |
| Real subscription prime | The OMP footer displayed GPT-6.2 Sol on the subscription route. The observer read `openai-codex/gpt-6.2-sol` in the predecessor session. The real response returned `CT05_PRIME_O81K`. OMP emitted `input`, `before_agent_start`, `agent_start`, `turn_start`, and `agent_end`. Cachetoast Stop recorded 8,251 context tokens and the assistant marker. |
| First due submission | At 242.610 seconds after the recorded activity, OMP received `CT05_HELD_L29Q` once. The screen showed “Cachetoast held this prompt!” and `/cachetoast-handoff <key>`. The observer recorded the interactive `input` and an editor update to the exact original marker. It recorded zero `before_agent_start`, `agent_start`, `turn_start`, or `agent_end` events through the successor check. The generated receipt preserved the marker verbatim as the pending request. |
| Fresh keyed handoff | A separate terminal and empty session directory produced an OMP session ID different from the predecessor's. Its only input was `/cachetoast-handoff <key>` with the key displayed by the predecessor. The screen showed the review notice and the original marker. The editor readback matched all 848 characters of the generated receipt, including trailing whitespace. The observer recorded zero model-start events and the draft remained unsent. |

- Cachetoast `0.1.2` at `8318b83f0936fc6dd28dcebb66fa8690330fd68e`, OMP `19.1.1`, Orca CLI `1.4.291`, and Node.js `v26.12.1`. The installed OMP adapter and shared runtime matched the checkout byte for byte. Offload fleet integrity job `11a05ad9` ran on the Mac mini and reported bundle v16 current for offline integrity.
- The separate local project used Cachetoast's OMP installer with a disposable config home and OMP session directories. The repo-local TTL was 5 minutes, which set a 4-minute idle deadline. A 100,000-token minimum kept the small synthetic prime below compaction eligibility while the session aged. After the deadline, the test lowered the project minimum to one token immediately before the first due input. No session state or transcript was seeded or edited.
- Both terminals ran the real OMP TUI with `--model=openai-codex/gpt-6.2-sol:medium`, `--no-tools`, `--no-skills`, `--no-rules`, `--no-context-files`, and `--no-extensions`, then explicitly loaded the installer-managed entrypoint stub, which imports the production Cachetoast adapter, and an observer that reads lifecycle and editor state. The run used no backend, model, lifecycle, or editor substitutes.
- The panes received synthetic terminal input only. Orca orchestration routing variables were unset for the OMP processes. The -07 project and Run were reserved. The protected Studio Cachetoast runtime, user configuration, trust settings, and credentials remained untouched.

The launch arguments and terminal submissions are shown below with disposable paths and identifiers replaced. `omp-bin` denotes the installed OMP 19.1.1 binary. Run each OMP process from the synthetic project's root and supply a separate empty session directory. The observer subscribed to OMP events and sampled `ctx.ui.getEditorText()` every 200 ms.

```sh
omp-bin --no-title --no-tools --no-skills --no-rules --no-context-files --no-extensions \
  -e "$probe/observe.mjs" -e .omp/extensions/cachetoast.ts \
  --session-dir "$sessions" --model=openai-codex/gpt-6.2-sol:medium
orca --environment local terminal send --terminal "$predecessor" \
  --text 'Reply exactly CT05_PRIME_O81K as plain text. Use no tools.' --enter --json
orca --environment local terminal send --terminal "$predecessor" \
  --text 'CT05_HELD_L29Q' --enter --json
orca --environment local terminal send --terminal "$successor" \
  --text "/cachetoast-handoff $key" --enter --json
```

## Earlier MacBook attempts

On December 11, 2026, real OMP 19.1.1 started in disposable terminal sessions on the MacBook through Offload. OMP could not select the Codex model, and the Anthropic subscription model stopped at an authorization boundary. Neither attempt reached a due submission.

| Offload job | Observed result |
| --- | --- |
| `805ea18e` | OMP displayed `Warning: Model "openai-codex/gpt-6.2-sol" not found`. The local route readback returned no selected model. No model prompt was submitted on this route. |
| `ac62f49b` | OMP selected `anthropic/claude-sonnet-5-5`. After the synthetic prime was submitted, OMP displayed `No API key`. The probe stopped at that boundary and did not observe a completed backend turn. |

### MacBook versions and commands

- Cachetoast `0.1.2` at `8318b83`, OMP `omp/19.1.1`, and Node.js `v26.12.1`. The fleet integrity check returned `fleet bundle: current (v16, offline integrity only)`.
- Offload ran the probe with `offload exec --operator --no-local --priority high --require hostname=Hunters-MacBook-Pro-M1 --timeout 8m -- sh -c '<run PTY probe>'`. The MacBook route is documented in Fleet Ops, `reports/2026-12-02-quota-programmatic-probe.md`. It had reported both providers on December 2.
- The probe created a unique temporary project with `git init -q` and `node <source>/bin/cachetoast.mjs init --repo <project> --provider omp --min-context-tokens 100000 --omp-cache-ttl 5m`. Cachetoast's user config write and OMP session storage used temporary directories.
- The probe opened the terminal with `omp --no-title --no-tools --no-skills --no-rules --no-context-files --no-extensions -e <observer> -e .omp/extensions/cachetoast.ts --session-dir <sessions> --model=<provider/model>`. The disposable observer recorded lifecycle events and registered `/ct05-route` for a local model readback. The command ran the real OMP TUI and explicitly supplied the installer-managed Cachetoast extension. The probe used no backend stub and patched no lifecycle, editor, or model methods.
- After a completed prime, the planned check would wait past the configured five-minute TTL, lower the synthetic project's context threshold, submit the marker once, and run `/cachetoast-handoff <key>` in a distinct OMP session. The probe stopped before those steps. No permission, login, or trust changes were made.

## Chain of Custody

- Author — Codex executor, `openai-codex/gpt-6.2-sol`, medium, explicit fleet scoped.
- Dispatcher — Cachetoast Work-Orchestrator, local acceptance task `task_d8102b44651b` and MacBook task `task_df888ebbc419`.
- Cross-family review — Verdict and reviewer custody are recorded in the exact-commit handoff.
