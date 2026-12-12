# Cachetoast 09 — Who starts idle compaction in OMP 19.1.1?

**Why this matters** — Two idle timers can call the same compaction machinery. A user who enables both needs to know whether Cachetoast yields to OMP.

**Keep the [one-compactor guidance](../../README.md#omp-support).** An interactive extension can read the effective `compaction.idleEnabled` value. The tested Cachetoast adapter does not consult it. After native success, Cachetoast tried again without making another model request. After native failure, Cachetoast completed the compaction.

Tested December 11, 2026 against Cachetoast `9c65b903160ad4456460fe823442c4cb4fcd714d`. Scope comes from Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-09`.

## Interactive client with a loopback model

The installed OMP 19.1.1 client returned the following settings in separate macOS terminal sessions. The saved profile and one-shot `--config` overlay deliberately disagreed. The extension read the overlay at factory initialization and `session_start`.

| Saved profile | Overlay | Registry value | Registry provenance |
| --- | --- | --- | --- |
| On | Off | `false` | `overlay` |
| Off | On | `true` | `overlay` |

The settings scope was `pi.pi.settings`. The properties `pi.settings`, `ctx.settings` and `ctx.getSettings` were undefined.

### What happened after the second turn

Every session had two `input`, two `agent_start` and two `agent_end` events. Both turns reported 1,200 context tokens. Each column below is one session. The first pair received short text from the stub. The third received a valid handoff document for the native request.

| Event or record | Native off | Native on, plain text | Native on, document |
| --- | ---: | ---: | ---: |
| `auto_compaction_start` with reason `idle` / `auto_compaction_end` | 0 / 0 | 2 / 2 | 1 / 1 |
| Cachetoast calls to `ctx.compact` | 1 | 1 | 1 |
| Cachetoast `onComplete` / `onError` | 1 / 0 | 1 / 0 | 0 / 1 |
| `session_before_compact` / `session.compacting` | 1 / 1 | 2 / 2 | 1 / 1 |
| `session_compact` / transcript compaction entries | 1 / 1 | 1 / 1 | 1 / 1 |
| Loopback POSTs during the Cachetoast call | 3 | 3 | 0 |

Times below are milliseconds after the second deferred Stop. Native starts identify OMP's actions. The wrapped `ctx.compact` identifies Cachetoast's call. [`fromExtension`](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/extensibility/shared-events.ts#L101-L107) describes who supplied the result, so the probe uses the call trace to identify the timer.

- **Off.** Cachetoast called at +240,010 and completed at +240,050. One auxiliary POST at +240,006 preceded that call and is excluded from its count.
- **On, plain text.** OMP started `handoff` at +60,002. The reply lacked the [required Goal heading](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-handoff.ts#L165-L180). OMP reported no document, then started and skipped `shake` at +60,016. Those two action pairs came from one idle window. Cachetoast called at +240,010 and completed at +240,048.
- **On, document.** OMP started `handoff` at +60,001 and committed a compaction at +60,008. Usage fell to 217 tokens, still above the test minimum of 20. Cachetoast called at +240,045, received [`Already compacted`](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L1516-L1526) at +240,059 and recorded `failed` at +240,065. No further POST or second compaction entry appeared through the end of observation.

A guard that yields whenever the switch is on would lose the successful fallback in the plain-text case. A later guard could check for a committed compaction since the last turn and preserve the fallback when native work fails or skips.

### Reproduction

1. Give each run a fresh project, home, agent directory and session directory. Give each a separate loopback `openai-completions` model with a synthetic key, a 128,000-token context and 1,024-token output cap. Return synthetic text, a stop delta, usage of 1,200 input and 12 output tokens, and `[DONE]` over SSE.
2. In each disposable agent profile set `compaction.idleThresholdTokens` to 500, `idleTimeoutSeconds` to 60 and `keepRecentTokens` to 32. Leave `compaction.enabled` at its default. Set `compaction.idleEnabled` as shown above and supply the conflicting value in a separate YAML file via `--config`. In the project set Cachetoast `minContextTokens` to 20, `targetTokens` to 100,000 and the OMP TTL to `5m`.
3. Start the interactive client in a PTY using `--offline --no-extensions -e <probe.ts> --model ct-loopback/stub`. Have the observer load the tested `lib/omp-extension.mjs`, wrap its event registrations to count and forward `ctx.compact` and both callbacks, and log OMP events independently. Pass the original arguments through. Count transcript entries after shutdown.
4. Submit two synthetic prompts, waiting for each `agent_end` and deferred Stop write. Use the second Stop's `lastActivity` as time zero (activity 4). Leave the editor empty for 260 seconds, then terminate the client, close the loopback server and remove the disposable directories.
5. Run the off/on pair with short plain replies. Repeat the on case in a third project. For auxiliary requests in that case, return a synthetic Markdown document with `## Goal`, `## Progress` and `## Next steps` headings. Keep ordinary turn and composer prediction replies short.

## Which timer owns the work?

**Static trace.** OMP 19.1.1 source at `31ffee513f27a01bba7d4dfbe12bae239cdc646a` documents the [extension registry](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/extensions.md#runtime-setting-overrides). With `pi` as the extension factory argument, the probe reads the value and the layer that supplied it.

```ts
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry"

const idle = lookup("compaction.idleEnabled")
const enabled = idle?.get(pi.pi.settings)
const source = idle?.provenance(pi.pi.settings)
```

- **OMP** starts [idle maintenance](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/modes/interactive-mode.ts#L2083-L2105) for the interactive view. After `agent_end`, it waits for the session to settle. [The scheduler](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/idle-maintenance.ts#L133-L289) checks the switch, a positive token threshold, current usage and cache persistence. It checks again at expiry. The [native defaults](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/context-settings.ts#L302-L342) are off, 200,000 tokens and 300 seconds. The [idle path](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L5575-L5582) is independent of the general `compaction.enabled` switch.
- **Cachetoast** defers Stop after `agent_end` and arms its own timer below the immediate compaction target. At expiry it rechecks activity, time, idle state, pending messages and token count. It records `attempting` and calls `ctx.compact` if still eligible. Its callbacks belong to this call. The adapter neither reads the native switch nor subscribes to native compaction events. See `lib/omp-extension.mjs:13–20`, `lib/pi-extension.mjs:70–102,166–190` and `lib/idle.mjs:5–30`.

## Synthetic adapter check

On macOS with Node v26.12.1, 16 cases passed using the base adapter, a fake clock and a synchronous `ctx.compact` stub. Start each case with 220,000 tokens and a fresh version 1 Cachetoast config. Emit `session_start`, then a busy `agent_start` and `agent_end`. Let the deferred Stop see an idle session. The resulting minimum was 100,000, target 250,000 and TTL five minutes.

Cross a mock idle flag (off or on) with two event sequences (no native events, or both `session_before_compact` and `session_compact` at 180 seconds). For each combination, substitute four usage values at that point. The adapter read zero settings and registered zero handlers for either native event.

| Usage at expiry | Calls to `ctx.compact` per case | Stub completions per case |
| --- | ---: | ---: |
| 220,000 or 125,000 | 1 | 1 |
| 99,999 or unavailable | 0 | 0 |

Every request entered with status `attempting` at 240 seconds and ended as `succeeded`. There were no repeats through 360 seconds. The fake events test how the adapter reacts to a notification alone. The injected usage controls whether the later request remains eligible.

## Limits and execution notes

- **Backend evidence.** All model responses and usage were synthetic. A second client call after success produced no extra model traffic here. The runs establish no provider behavior, cache hit, quota effect or cost.
- **Instrumentation.** A passive [`session_before_compact` listener](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L2560-L2573) can suppress speculative work. These observations cover instrumented interactive sessions with shortened native timing. They leave other clients and production timing untested. Each process required SIGKILL after the SIGTERM grace period. All three were reaped and their disposable directories removed.
- **DEGRADED** — Offload queue deadlines expired before the fixture and its Fleet check started. Both ran locally after confirmed cancellation. Two placements lacked the OMP binary. A preliminary session with a longer stub reply ended in a turn error and was excluded. Memory pressure delayed the replacement job, which was cancelled before the local paired run. The document control and trace checks ran on Offload. Fleet v17 passed offline integrity.

## Chain of Custody

- Author and test executors — Codex, `openai-codex/gpt-6.3-astra`, high.
- Dispatcher — Cachetoast Core Gen 6 via the Cachetoast 09 Work-Orchestrator.
- Cross-family review and named reader — OMP `@review-codex`, `anthropic/claude-opus-5-5`, high. The review receipt records the verdict against the exact report commit.
- Readability and use review — Separate Codex `openai-codex/gpt-6.3-astra` reader, high. The receipt also records any recheck of figures changed after review.
