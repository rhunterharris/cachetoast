# Cachetoast 10 — OMP 19.1.1 warming and hold timing

**Why this matters** — A five-minute estimate can put the hold before or after OMP’s first warming decision. OMP normally schedules from dispatch. Cachetoast counts from its deferred Stop after the turn. Changing the warming mode alone left the hold unchanged in all 108 synthetic cases.

If the intended retention is known, `init --omp-cache-ttl 5m` or `1h` sets the Cachetoast estimate. It changes neither OMP’s request nor its warming policy. A hold gives no evidence of cache expiry.

December 12, 2026. Fleet-ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, row `cachetoast-10`. This adds a shared-clock test to the [earlier source trace](../cachetoast-10.md). It uses Cachetoast `a63066f766bfa987f5d8517b58322992a87c27be` and `can1357/oh-my-pi` tag `v19.1.1` at `31ffee513f27a01bba7d4dfbe12bae239cdc646a`. OMP paths below start at `packages/coding-agent/src/` unless marked otherwise. “Warmer” refers to `session/cache-warmer.ts`.

## When the clocks diverge

Times are seconds after dispatch. The synthetic response and deferred Cachetoast Stop occur together. The table shows the ordinary decision timer in `idle` mode. No refresh or compaction ran.

| Request → reported write tier | Stop | Active timer before → after response | Timer after settlement | First hold |
| --- | ---: | ---: | ---: | ---: |
| Short → short, short-only model | 0 | 270 → 270 | 270 | 240 |
| Short → short, environment short | 90 | 270 → 270 | 270 | 330 |
| Long → long, both tiers available | 0 | 3,240 → 3,240 | Canceled | 3,300 |
| Long → short, both tiers available | 90 | 3,240 → 360 | 360 | 3,390 |
| Short → long, environment short | 90 | 270 → 3,330 | Canceled | 330 |

A change of tier reschedules a pending decision from the response time. An unchanged tier keeps the dispatch schedule. Cachetoast ignores the reported split. For example, the fourth row still gives the user a 55-minute idle window even after a five-minute write report. See Warmer lines 642–661, 704–740 and 811–831, and `lib/pi-extension.mjs:65–69,166–188`.

## Which sessions can warm

All nine combinations of setting and session cap chose the lower mode in the order below. Both default to `idle`. An SDK cap of `off` omits the warmer. A user setting of `off` can leave response tracking active.

| Effective mode | Active run | Once the run goes idle |
| --- | --- | --- |
| `off` | No warming timer | None |
| `streaming` | Eligible main requests can schedule a decision | Timer canceled |
| `idle` | Same as streaming | Short timer can continue within 30 minutes of arming. The ordinary 54-minute long timer falls outside that window. |

The window starts before any wait for dispatch. Two additional short-tier checks delayed dispatch by 1,530,000 and 1,530,001 ms, then settled immediately. OMP kept the decision at exactly 1,800,000 ms from arming and canceled the one a millisecond later. These checks held earlier callbacks pending to isolate the cutoff.

A declared lifetime over ten seconds allows a delay of 90% of the lifetime, with at least ten seconds left. Changed context, replay restrictions, cost estimates or an extension decision can prevent refresh. OMP can prewarm or replay. An active run can also compact instead. See `sdk.ts:5064–5089,5170–5193`, `session/settings.ts:1330–1356`, `session/agent-session.ts:2450–2457` and Warmer lines 47–73, 133–137, 664–695, 757–782, 811–889 and 1146–1225.

Interactive, RPC, RPC UI and ACP main sessions use this SDK path. RPC can change the setting with `set_cache_warming`. Print and JSON sessions dispose of the warmer at exit. New task workers have a streaming cap. Warming eligibility does not establish prompt interception. Cachetoast’s ACP support remains limited to idle compaction. See `main.ts:612–628,2495–2537,2686–2688,2887–2899,2954–2976`, `modes/rpc/rpc-mode.ts:2855–2861`, `session/agent-session.ts:7223–7233`, `task/executor.ts:5265–5269` and [README](../../../README.md#L82-L90).

While active, the default `auto` strategy compares further refresh spending with rewriting or compacting the context. `keepalive` excludes bridge compaction. `compact` favors it at the first eligible decision. Once idle, OMP can refresh or stop. See `session/settings.ts:1358–1384` and Warmer lines 1125–1136 and 1204–1225.

## Which retention signals count

For Anthropic Messages the request’s `cacheRetention` takes priority over a non-`auto` `providers.cacheRetention`, then a recognized `PI_CACHE_RETENTION`, then the provider default. Supported long retention adds `ttl: "1h"` to the normal ephemeral marker. Unsupported long falls back to short in the warmer. `none` selects no warming tier. See `session/settings-stream-fn.ts:109–114,171–178`, `session/agent-session.ts:6501–6510`, `packages/ai/src/utils.ts:748–761`, `packages/ai/src/providers/anthropic.ts:551–569` and Warmer lines 144–208.

| Signal at the extension | What Cachetoast used |
| --- | --- |
| Optional `ctx.model` with `compat.supportsLongCacheRetention` and `promptCache.long` | Both truthy give 1h. Otherwise 5m. OMP uses the selected tier’s `promptCache.short` or `.long` in seconds. A missing lifetime prevented scheduling. |
| Environment | `long` gives 1h. `short` and `none` give 5m. An explicit OMP short request with environment long still gave a 1h estimate. Reversing the two gave 5m. With both model fields and no environment hint, even request `none` gave 1h. |
| Assistant `message_end` usage | OMP can adopt positive `usage.cttl.ephemeral5m` or `ephemeral1h` write counts. When both were positive it chose long. Cachetoast recorded no observed TTL in any case. |
| Cachetoast configuration | User `omp.cacheTtl` of 5m overrode a 1h guess and held at 4 minutes. A 1h override of 5m held at 55 minutes. Repo `.cachetoast/local.json` at 30m overrode user 5m and held at 25 minutes. |

The ordinary extension context has no dedicated resolved-tier, `promptCacheEntry` or `cacheWarmingStatus` field. A request hook can see a mutable provider payload. The warming decision event carries action and costs but omits expiry and outcome. Session entries may include historical `model_usage.cacheRefresh`. Cachetoast consumes none of these for its estimate. The effective default, missing write split, actual refresh and next request’s cache state remain unknown for a real session.

The runner binds session settings during extension handlers. Access via `findScopedSettings` in a compiled extension remains untested. Even a successful lookup could return `auto`. Retention labels also vary by provider. Bedrock checks `supportsLongPromptCacheRetention`. The OpenAI Responses path can request 12h for long. See `extensibility/extensions/runner.ts:2125`, `config/settings.ts:4512–4522,4541–4554`, Warmer lines 156–162 and `packages/ai/src/providers/openai-responses.ts:1816–1835`.

Sources for the extension fields include `extensibility/extensions/types.ts:800–832,1208–1217`, `extensibility/extensions/lifecycle-mirror.ts:142–153`, `extensibility/shared-events.ts:448–480`, `session/agent-session.ts:4941–4946,6468–6483,6720–6741`, `session/session-manager.ts:857–879`, `session/session-entries.ts:179–195`, `lib/omp-extension.mjs:6–19` and `lib/runtime.mjs:17–39,98–100,249–262`.

## How to repeat the check

Offload job `3776de6a` on Studio, Node.js 22.22.1. Load the tagged Warmer from its mode declarations onward with Node’s TypeScript stripping and the tagged `resolveCacheRetention` bound to an isolated environment. Use synthetic Anthropic Messages models with 300 and 3,600 second lifetimes, a fixed price function, prewarm support, no bridge and a stream that fails if called. Leave credentials absent. Capture timers and replace the clock.

Call `start`, its dispatch callback, `onResponse` and `onAgentSettled`. Record `status.nextWarmAt` before and after the response and after settlement. Give the same message to Cachetoast’s `agent_end` and run its zero-delay callback while idle. Use the [extension fixture pattern](../../../test/integration.test.mjs#L1939-L1955), 100,000 tokens, a 250,000-token target and no Orca channel. Keep other timers pending. Across 18 configurations × 3 modes × 2 fresh sessions, ordinary input passed 1 ms early, held at the deadline and passed on resubmission. See `lib/policy.mjs:16–21,29–38` and `lib/pi-extension.mjs:136–164`.

This tests scheduling and the input-first fallback. It used no live client, credentials or customer transcripts and measured no provider outcome.

## Chain of Custody

- Author and source executor — native Codex, `openai-codex/gpt-6.3-astra`, high.
- Dispatcher — Cachetoast Core Gen 9 via the cachetoast-10 Work-Orchestrator.
- Cross-family review and named reader — Studio OMP `@review-codex`, `anthropic/claude-opus-5-5`, high. Readability and use — native Codex, `openai-codex/gpt-6.3-astra`, high. The exact-commit receipt records verdicts and any changed-number checks.
