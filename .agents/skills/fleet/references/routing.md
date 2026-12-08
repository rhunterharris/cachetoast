# Fleet routing (bundle v13)

Run `scripts/fleet_launch.py --task <task>`. Use `--provider` for a fallback and `--effort` within the listed bounds. Direct (not a `launch` line): `omp --model <provider/model> --thinking=<level>`; `codex exec -m <native-id> -c model_reasoning_effort=<level>`.

| Task | 1st | 2nd | 3rd | Raise effort or switch |
|---|---|---|---|---|
| `scoped` | codex `gpt-6.2-sol` medium-xhigh | claude `claude-sonnet-5-5` high-xhigh | antigravity `gemini-4-hydrogen` medium-high | Verification fails after one fix. |
| `design` | claude `claude-opus-5-5` medium-xhigh | codex `gpt-6.2-astra` high-xhigh | antigravity `gemini-4-neon` high | The cause remains open after one pass, or the change crosses services. |
| `reasoning` | claude `claude-fable-5-2` medium-xhigh | codex `gpt-6.2-astra` high-xhigh | antigravity `gemini-4-neon` high-xhigh | An independent check fails or two families disagree. Fable: high for hard work; max for one costly, hard-to-check answer after xhigh fails a check. |
| `agentic` | claude `claude-fable-5-2` medium-xhigh | antigravity `gemini-4-neon` medium-high | codex `gpt-6.2-sol` medium-xhigh | The agent repeats tool calls, gets stuck, or misses required steps. Fable starts at high for hard work. |
| `writing` | antigravity `gemini-4-neon` medium-high | codex `gpt-6.2-sol` medium-high | claude `claude-sonnet-5-5` medium-high | Sources conflict, claims lack evidence, or filler remains after one edit. Check claims with another model family. Owner-facing reports get the final agy pass. |
| `review` | codex `gpt-6.2-sol` high-xhigh | claude `claude-opus-5-5` high-xhigh | antigravity `gemini-4-neon` high | Skip the author's family. Check each proposed blocker against the evidence. Stage 3 uses the review-claude and review-codex pins. |
| `mechanical` | codex `gpt-6.1-terra` medium-high | claude `claude-haiku-5-5` low-high | antigravity `gemini-4-hydrogen` low-high | Two schema checks or spot checks fail. Use the review row if the work lands as code. |
| `lookup` | codex `gpt-6.1-terra` low-medium | claude `claude-haiku-5-5` low-medium | antigravity `gemini-4-hydrogen` low-medium | A source or schema check fails. Try DeepSeek (oneshot alias, low) first when its paid route is worth the cost. |
| `browser_ops` | omp `openai-codex/gpt-6.2-sol` medium-high | omp `anthropic/claude-sonnet-5-5` medium-high | - | Use a checked-in Playwright or CDP script first. See owner-boundary.md. |
| `canary` | claude `claude-haiku-5-5` medium | codex `gpt-6.1-terra` medium | antigravity `gemini-4-hydrogen` medium | Pilot exit check 3 changes this effort in a test release. |

## OMP role pins

Check pins with `fleet_launch.py --role <alias>`. The fleet-ops Tier-2 applies them with `tools/fleet_pins.py`.

| Alias | Pin | Use |
|---|---|---|
| `@scoped` | `anthropic/claude-sonnet-5-5:high` | Specified change with tests |
| `@design` | `anthropic/claude-opus-5-5:high` | Open cause, design, or integration |
| `@research` | `anthropic/claude-fable-5-2:xhigh` | Long, ambiguous research or analysis |
| `@visual` | `openai-codex/gpt-6.2-astra:high` | Screenshots, UI/UX, computer use |
| `@metric` | `anthropic/claude-opus-5-5:xhigh` | Optimization against a metric |
| `@writing` | `anthropic/claude-sonnet-5-5:high` | Text for the owner or outside readers |
| `@mechanical` | `openai-codex/gpt-6.1-terra:medium` | Edits, collection, ledgers |
| `@oneshot` | `deepseek/deepseek-flash:low` | One-turn lookup or classification |
| `@review-claude` | `openai-codex/gpt-6.2-sol:high` | Stage 3 review of Claude-written work |
| `@review-codex` | `anthropic/claude-opus-5-5:high` | Stage 3 review of Codex-written work |
| `@fleet-canary` | `anthropic/claude-haiku-5-5:medium` | Canary alias for release tests (no production work) |

- Verified role pins on the launch host with dispatch_custody.py (2026-12-05).
- The writing pin names Claude Sonnet; the Playbook prefers Gemini for copywriting. This is known drift for a later routing refresh.
