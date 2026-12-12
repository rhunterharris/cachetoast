# OMP 19.1.1 idle compaction in interactive sessions

**Why this matters** — Cachetoast and OMP can each start compaction after the same turn. An extension can read OMP’s effective switch, but that switch alone says nothing about whether OMP finished the work.

**Keep the [one-compactor guidance](../../../README.md#omp-support).** The current adapter schedules independently. A future guard could check for a committed compaction since the last turn and preserve the fallback after a skip or failure.

December 12, 2026 · Cachetoast `a63066f766bfa987f5d8517b58322992a87c27be` · Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-09`. This run extends the [earlier probe](../cachetoast-09.md) with a fixture that runs OMP’s scheduler alongside Cachetoast’s timer.

## Which setting did OMP use?

With `pi` as the extension factory argument, import `lookup` from `@oh-my-pi/pi-coding-agent/config/registry`. Resolve `const idle = lookup("compaction.idleEnabled")`. The [versioned extension guide](https://github.com/can1357/oh-my-pi/blob/v19.1.1/docs/extensions.md#runtime-setting-overrides) documents both `idle?.get(pi.pi.settings)` for the effective value and `idle?.provenance(pi.pi.settings)` for the layer that supplied it. An unknown key returns no handle.

In the interactive client, the registry followed the conflicting `--config` file at factory initialization and again at `session_start`.

| Saved profile | Overlay | Effective value | Source |
| --- | --- | --- | --- |
| On | Off | `false` | `overlay` |
| Off | On | `true` | `overlay` |

The [event context](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/extensibility/extensions/types.ts#L800-L962) declares neither `ctx.settings` nor `ctx.getSettings`. The [factory API](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/extensibility/extensions/types.ts#L1905-L1923) supplies the SDK under `pi.pi`. OMP [handles idle work independently](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L5575-L5582) of the general `compaction.enabled` switch.

## Interactive client with a loopback model

In all six sessions, `pi.settings`, `ctx.settings` and `ctx.getSettings` were undefined at `session_start`. The registry read worked in all six. Three controls ran without Cachetoast for 75 seconds after the second `agent_end`. Three more sessions loaded Cachetoast and ran for 260 seconds after the second Stop (activity 4).

| Event or record per session | Native off, plain text | Native on, plain text | Native on, handoff document |
| --- | ---: | ---: | ---: |
| Automatic starts with reason `idle` / ends, controls | 0 / 0 | 2 / 2 | 1 / 1 |
| Transcript compaction entries, controls | 0 | 0 | 1 |
| Automatic starts with reason `idle` / ends, with Cachetoast | 0 / 0 | 2 / 2 | 1 / 1 |
| Cachetoast calls to `ctx.compact` | 1 | 1 | 1 |
| Cachetoast completions / errors | 1 / 0 | 1 / 0 | 0 / 1 |
| `session_before_compact` / `session.compacting` with Cachetoast | 1 / 1 | 2 / 2 | 1 / 1 |
| `session_compact` / transcript entries with Cachetoast | 1 / 1 | 1 / 1 | 1 / 1 |
| Loopback POSTs during Cachetoast’s call | 3 | 3 | 0 |

The following times are milliseconds from the second Stop in the sessions with Cachetoast.

- **Off.** Cachetoast called at +240,005 and completed at +240,018. One additional POST at +240,004 preceded the call.
- **On, plain text.** OMP started `handoff` at +60,002. It received no usable document and skipped `shake` at +60,007. Both event pairs came from one idle window. Cachetoast called at +240,005 and completed at +240,016.
- **On, handoff document.** OMP started at +60,001 and committed at +60,007. Usage fell to 217 tokens, above Cachetoast’s test minimum of 20. Cachetoast called at +240,004 and received [`Already compacted`](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L1516-L1526) at +240,006. That second call added no model request or compaction entry.

Count each [automatic start and end](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/extensibility/shared-events.ts#L256-L274) as a method event. One idle window can try several methods. OMP emits [`session_compact` after it appends an entry](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L2935-L2978). Its [`fromExtension` flag](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/extensibility/shared-events.ts#L101-L107) identifies who supplied the entry. To identify which timer initiated work, trace native starts with reason `idle` and Cachetoast’s [call to `ctx.compact`](../../../lib/pi-extension.mjs#L70-L101) separately.

### Reproduction and limits

Follow the [interactive procedure](../cachetoast-09.md#reproduction) in six fresh projects with separate homes and terminal sessions on Apple Silicon. Use the installed OMP 19.1.1 offline client, real clocks and a loopback `openai-completions` streaming model with a 128,000-token context and 1,024 output limit. Report 1,200 input and 12 output tokens. Both completed turns showed 1,200 context tokens in each session. Return plain text or a valid handoff document for the native request as shown above.

Leave general compaction on. Set the native idle threshold to 500 tokens, timeout to 60 seconds and retained tail to 32 tokens. For the longer runs, load the base revision’s adapter with a five-minute TTL and 100,000-token target. Wrap its `ctx.compact` and callbacks to count and forward them. The controls omit both the adapter and the [`session_before_compact` listener that can suppress speculation](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/session-maintenance.ts#L2560-L2573).

Only the interactive client was tested. Synthetic responses and usage establish no provider cost or cache effect. No trust or authentication prompt appeared. All six clients required SIGKILL after the SIGTERM grace period. The executor reaped them and removed the disposable files.

## Versioned scheduler fixture

All eight cases passed on Node 22.22.1. The last two columns count calls to stub methods through 360 seconds of simulated idle time. The fixture produces no real summaries, model requests or OMP compaction events.

| Native switch and delay | Usage change from 220,000 tokens | OMP `runIdleCompaction` | Cachetoast `ctx.compact` |
| --- | --- | ---: | ---: |
| Off, 60 s | None | 0 | 1 |
| On, 60 s | None | 1 | 1 |
| On, 60 s | OMP stub leaves 100,000 | 1 | 1 |
| On, 60 s | OMP stub leaves 99,999 | 1 | 0 |
| On, 60 s | Drop to 199,999 at 30 s | 0 | 1 |
| On, 60 s | Start at 199,999 and rise to 220,000 at 30 s | 0 | 1 |
| On, 300 s | None | 1 | 1 |
| On, 300 s | Cachetoast stub leaves 99,999 | 0 | 1 |

Every Cachetoast call came at 240 seconds. Each one recorded `attempting` and then `succeeded` after the stub callback. The adapter accessed the factory’s `pi` property zero times. OMP called at the configured delay when eligible. The last two cases isolate timer order. They omit any host events or session transitions that a real `ctx.compact` might trigger.

To reproduce the fixture, use the following setup.

1. Extract `src/session/idle-maintenance.ts` from `@oh-my-pi/pi-coding-agent@19.1.1` (npm tarball SHA-1 `b1bd1a923063948f9acc8b4d189bb9cde67989dd`). Keep the [scheduler body](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/idle-maintenance.ts#L60-L288) from `const RECAP_MIN_SECONDS` onward and strip TypeScript types. Supply a settled session, fixed settings, inert listeners, recap off, no model and no cache entry. Use the [native threshold](https://github.com/can1357/oh-my-pi/blob/v19.1.1/packages/coding-agent/src/session/context-settings.ts#L302-L342) of 200,000.
2. In a fresh installation per case, load [Cachetoast’s OMP adapter](../../../lib/omp-extension.mjs#L13-L20) with a counted SDK getter. Use a five-minute TTL, 100,000 minimum and 250,000 target. Feed both schedulers the same usage. Emit `session_start` to Cachetoast, then `agent_start` and `agent_end` to both. Make the session idle before [deferred Stop](../../../lib/pi-extension.mjs#L166-L190).
3. Advance mocked Date and timeout clocks to 0, 30, 60, 240, 300 and 360 seconds, draining promises after each step. Apply the listed usage changes. Count each scheduler’s calls separately and check [Cachetoast’s activity record](../../../lib/idle.mjs#L5-L30).

## Verification

On Mac Studio, Offload verified the npm package (`0e25fa98`) and checked the registry guide (`89259379`). The scheduler, context settings and extension types matched the v19.1.1 release tag byte for byte (`ecc07ec7`). The fixture passed (`68ff8330`), as did the two targeted OMP tests (`7ae5bc71`), all 103 repository tests (`b0037155`) and the demo (`b09c986a`). The package dry run listed 18 files and zero reports.

The first fleet check omitted a required symlink from its input. The full checkout passed v18 offline integrity (`73a72003`). The first fixture harness omitted the scheduler options argument. Passing an empty options object fixed the harness.

## Chain of Custody

- Author and interactive executor — Native Codex, `openai-codex/gpt-6.3-astra`, high effort.
- Dispatcher — Cachetoast Core Gen 9 via the Cachetoast 09 Work-Orchestrator, task `task_90c09a979550`, dispatch `ctx_9457ee0e346e`.
- Cross-family and named reader — Studio OMP `@review-codex`, `anthropic/claude-opus-5-5`, high effort. The exact-commit receipt records the verdict.
- Readability and use — Separate native Codex reader, `openai-codex/gpt-6.3-astra`, high effort. The receipt also records any recheck of figures changed after review.
