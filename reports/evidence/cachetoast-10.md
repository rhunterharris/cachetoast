# Cachetoast 10 — When an OMP prompt can be held

**Why this matters** — A large prompt can be held even if OMP refreshed the cache. Cachetoast’s hold deadline is 4 minutes under a 5m estimate or 55 minutes under a 1h estimate. OMP can refresh a five-minute entry while idle without resetting that deadline. Its ordinary one-hour refresh falls outside the idle warming window. If the estimate is too long, a prompt can pass after a shorter entry expired.

When the intended retention is known, `init --omp-cache-ttl 5m` or `init --omp-cache-ttl 1h` sets the Cachetoast estimate. Neither option changes OMP’s requests. Model capabilities alone cannot confirm which retention a request used or whether a refresh worked.

December 11, 2026. Fleet Ops `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, item `cachetoast-10`. Cachetoast base `9c65b903160ad4456460fe823442c4cb4fcd714d`.

## Cachetoast decisions in synthetic sessions

All 41 isolated fixtures passed on Node.js 22.22.1 through Offload. The probe verified the ten `lib/` files against the base commit and exercised Cachetoast’s OMP adapter with a fake extension host, clock and compaction callback. It made no provider requests.

Cachetoast listens for input and turn events. It does not consume OMP’s warming decisions, refresh records or tier-specific usage (`lib/omp-extension.mjs:13–20`, `lib/pi-extension.mjs:114–190`). Each Stop or prompt hook supplies a fresh guess and context size. Outside the recognized `PI_CACHE_RETENTION` values below, the guess is 1h only when **both** `model.compat.supportsLongCacheRetention` and `model.promptCache.long` are truthy. Cachetoast does not check the duration. These sessions had no observed TTL. The repo’s `.cachetoast/local.json` overrides the user’s `omp.cacheTtl`, and either beats the guess (`lib/omp-extension.mjs:6–10`, `lib/pi-extension.mjs:65–69`, `lib/runtime.mjs:17–39,91–100`).

| Synthetic inputs | Guess | Effective TTL | First hold if input runs first |
| --- | --- | --- | --- |
| No model, either field alone, `compat.long` in place of the support flag, or long value 0 | 5m | 5m | 4 min |
| Both fields, also tested with long value 1, extra `model.cacheRetention="short"`, or environment value `auto` | 1h | 1h | 55 min |
| Environment `long`, no model | 1h | 1h | 55 min |
| Environment `short` or `none`, both fields | 5m | 5m | 4 min |
| Environment `short`, user TTL 1h | 5m | 1h | 55 min |
| Environment `long`, user TTL 5m | 1h | 5m | 4 min |
| Both fields, user TTL 1h, local TTL 5m | 1h | 5m | 4 min |

**Boundary.** At 100,000 tokens, every case passed 1 ms before the deadline and held at exactly 240,000 or 3,300,000 ms in a separate session. Resending passed. At four minutes, switching from both fields to no model held, and the reverse passed. A fresh measurement of 99,999 tokens or missing usage passed. The deadline is TTL minus the smaller of 20% and five minutes (`lib/policy.mjs:16–21,29–38`, `lib/runtime.mjs:249–262,287–288,333–338`).

**Event order.** A submitted prompt advanced the clock. A held prompt, slash input, extension input and busy input did not. The adapter recorded Stop at the deferred `agent_end` check when idle. A still-busy check or intervening `agent_start` left the earlier time in place. Eligible input canceled the pending idle callback. When the callback ran first at the deadline and mock compaction succeeded for that activity, the prompt passed. When delayed to the full TTL, the callback skipped compaction and the prompt was held (`lib/omp-extension.mjs:15–19`, `lib/pi-extension.mjs:131–135,149–188`, `lib/runtime.mjs:195–201,211–219,253–256`, `lib/idle.mjs:12–25`, `lib/policy.mjs:32–33`).

**Reproduction.** Use the fixture pattern in `test/integration.test.mjs:2011–2058` with a temporary home and project, no Orca channel, a 100,000-token minimum and a 250,000-token target. For both fields use `compat: {supportsLongCacheRetention: true}` and `promptCache: {short: 300, long: 3600}`. Set the table inputs, emit `agent_end`, and run its zero-delay callback with `isIdle() === true`. Advance the fake clock without firing the compactor. Call `input` with ordinary interactive text and compare `undefined` (pass) with `{handled: true}` (hold). For the callback-first control, invoke the captured timer and complete the mock before input.

## OMP 19.1.1 source evidence

**Source and reproduction.** In the public `can1357/oh-my-pi` repository, `v19.1.1` points directly to commit `31ffee513f27a01bba7d4dfbe12bae239cdc646a`. The remote ref, peeled local tag and checkout HEAD agreed. Git reported `commit` for the tag ref. Both `packages/coding-agent/package.json:3` and `packages/ai/package.json:3` say `19.1.1`. Verify the pin with `git rev-parse 'v19.1.1^{commit}'` in a clone of the upstream repository.

OMP citations below use `packages/coding-agent/src/` unless prefixed with `packages/`. This is a source trace with artificial examples. No client or provider was run.

### Which sessions can warm?

The main loop arms the warmer for its latest request. Other request paths such as advisor and maintenance use separate wrappers. The effective warming mode is the lower of the session cap and `providers.cacheWarming`, ordered `off < streaming < idle`. Both default to `idle`. A cap of `off` skips construction. A setting of `off` stops refreshes but can leave response tracking active. See `sdk.ts:725–733,5064–5089,5188–5193`, `session/settings.ts:1330–1356` and `session/cache-warmer.ts:47–57,642–677,704–714`.

| Execution path | Warming with default settings | Source |
|---|---|---|
| Interactive TUI | Active and eligible idle periods. Its idle maintenance timer is separate. | `main.ts:1982,2495–2497,2686–2688,2708–2715,2899,2928–2930`, `modes/interactive-mode.ts:2095–2105` |
| RPC and RPC UI | Same main session. The RPC command `set_cache_warming` can change the session setting. | `main.ts:2686–2688,2887–2898`, `modes/rpc/rpc-mode.ts:2855–2861`, `session/agent-session.ts:8313–8317` |
| ACP | Its factory uses the same SDK default with per-session settings. Both ACP and RPC expose `ctx.mode === "rpc"`. | `main.ts:612–628,2495–2497,2506,2520–2537`, `modes/acp/acp-agent.ts:3315,3394–3397`, `modes/rpc/rpc-mode.ts:1956–1958` |
| Print/text and JSON | Same cap while running. Disposal cancels warming at exit. | `main.ts:2686–2688,2954–2976`, `modes/print-mode.ts:40–41,204–206`, `session/agent-session.ts:7224–7233` |
| Task spawn and selected one-shot helpers | The task executor caps new subagents at `streaming`. Standalone compression, agentic commit and worker warm-up opt out. | `task/executor.ts:5265–5269,5351–5354`, `compress/session.ts:42–47`, `commit/agentic/agent.ts:60–65`, `thread/worker-warm-up.ts:47–62` |

**Run boundaries.** Both enabled modes start in the streaming phase. OMP switches on the run-state notification `idle`. At that point `streaming` stops and `idle` checks the remaining window. A paused run stays active, even though an extension gets `agent_end` with `willContinue: true` and sometimes `awaitingAsyncWork: true`. On normal close OMP signals idle before the final notification. See `session/agent-session.ts:2452–2457,6237–6262,6319–6344,6450–6456` and `session/cache-warmer.ts:678–695,731–749`.

**Two clocks.** OMP arms at request start. The provider's `onPayload` callback updates the estimated touch time and reschedules a pending timer on dispatch. The ordinary delay is 90% of the selected lifetime with at least 10 seconds left. A missing lifetime or one of 10 seconds or less cannot schedule a refresh. Scheduling uses the current time, including when a response changes tier or a refresh completes. The idle cutoff stays at 30 minutes from arming the latest main request, including active time. OMP checks it on settlement and idle scheduling. See `sdk.ts:5170–5193`, `session/cache-warmer.ts:98–109,133–137,642–695,715–740,757–790,811–831,990–995`.

| Artificial lifetime | Ordinary first decision after dispatch, assuming no tier change | If the run settles promptly |
|---|---|---|
| 300 seconds | 270 seconds (4m 30s) | Can refresh within the original 30-minute window if eligible. |
| 3,600 seconds | 3,240 seconds (54m) | Outside that window. Can still refresh during a sufficiently long active run. |

The delay gives a decision time, not a promise of a request. By default, OMP estimates savings from prompt size, prices and the chance of continuation. It assumes 15% continuation when idle and applies a $0.05 savings floor. While active, it can also schedule a bridge compaction instead of a refresh. A refresh can prewarm or replay the request. A changed prefix, failed refresh or replacement request can end the sequence. See `session/settings.ts:1358–1409`, `session/cache-warmer.ts:68–73,100–107,116–131,769–773,821–831,924–927,969–994,1113–1136,1146–1181,1211–1225` and `session/agent-session.ts:6527–6545`.

Upstream timing and tier-change fixtures appear in `packages/coding-agent/test/cache-warmer.test.ts:431–481`. These are source references only.

### From model hints to a request

1. **Available tiers.** The Anthropic catalog declares `promptCache.short = 300` and `promptCache.long = 3600` in seconds. Configured lifetimes replace the catalog map, so a missing tier is unknown. `compat.supportsLongCacheRetention` is a separate capability. See `packages/catalog/src/compat/rules/providers/anthropic.kdl:9–22`, `packages/catalog/src/build.ts:101–109,536–542` and `packages/catalog/src/types.ts:688–689,1533–1538,1777–1789`.
2. **Requested tier.** For the Anthropic path traced here, a per-request `cacheRetention` wins over a non-`auto` `providers.cacheRetention`. The default `auto` leaves it unset. Next comes a valid `PI_CACHE_RETENTION` (`short`, `long` or `none`), then the provider default. For example, an explicit `short` request beats a `long` setting, and a `short` setting beats an environment hint of `long`. The warmer mirrors this precedence but its initial choice can be provisional. See `session/settings.ts:1296–1313`, `session/settings-stream-fn.ts:109–114,171–178,201`, `session/agent-session.ts:6501–6510`, `packages/ai/src/stream.ts:1884` and `packages/ai/src/utils.ts:748–761`.
3. **Anthropic Messages.** With the 300/3,600 map above, `short` selects five minutes and emits an ephemeral marker without a TTL. Supported `long` selects one hour and adds `ttl: "1h"`. Unsupported `long` falls back to short. With no override, OMP's internal default can take either branch on a long-capable model. `none` gives the warmer no tier and omits the normal cache controls. A separate identity block can still add an ephemeral marker. Retries can strip the TTL or all breakpoints. See `session/cache-warmer.ts:144–150,174–197,642–652` and `packages/ai/src/providers/anthropic.ts:551–569,3718–3729,3784–3793,4094–4098,5333–5349,5583,5716`.

### What an extension can observe

| Surface | Evidence and limit |
|---|---|
| Ordinary context | `ctx.model` may expose API, provider, tier lifetimes and compatibility. It can be absent. `getContextUsage()` supplies occupancy. The context has no dedicated field for the resolved request tier, active timer or host `promptCacheEntry` getter. See `extensibility/extensions/types.ts:800–832`, `extensibility/extensions/runner.ts:1969–1987`, `packages/tui/src/status-line/types.ts:10–17` and `session/agent-session.ts:6472–6483`. |
| Request and response hooks | `before_provider_request` can see a provider-specific payload, including any visible `cache_control` markers. Later handlers can replace it. `after_provider_response` supplies metadata before body consumption. Neither establishes the final write. See `sdk.ts:4974–4979,5124–5125`, `extensibility/extensions/types.ts:1208–1217`, `extensibility/extensions/runner.ts:2753–2786` and `packages/ai/src/providers/anthropic.ts:2393–2406`. |
| Assistant `message_end` | Optional `message.usage.cttl.ephemeral5m` and `ephemeral1h` count written tokens by tier. OMP prefers a positive 1h count if both are present and can reschedule a pending timer. Aggregate read/write counts alone do not identify the tier. See `extensibility/extensions/lifecycle-mirror.ts:71–79,142–153`, `packages/ai/src/providers/anthropic.ts:1394–1407,2959,3335`, `session/agent-session.ts:4941–4946` and `session/cache-warmer.ts:200–209,704–728`. |
| Warming decision | `cache_warming_decision` offers an action, optional method, costs and continuation probability. It omits phase, tier, expiry and result. An override can change the action. Session and RPC `cache_warming_start/end` events have no corresponding extension mapping. See `extensibility/shared-events.ts:448–480`, `session/cache-warmer.ts:834–889`, `session/agent-session.ts:2452–2453,6414–6419`, `extensibility/extensions/lifecycle-mirror.ts:113–237` and `modes/rpc/wire/events.ts:128–149`. |
| Session records | `ctx.sessionManager.getBranch()` or `getEntries()` can include off-transcript `model_usage` records for `cache-warm` or `cache-warm:extension-override`. Optional `cacheRefresh` carries `sentAt` and OMP's historical classification. It may be absent. This record does not establish the state of the next request. See `session/session-manager.ts:857–879,3724–3745`, `session/session-entries.ts:179–195`, `session/agent-session.ts:6720–6744` and `session/cache-warmer.ts:943–963`. |

## What the clocks imply

Assume the request dispatch and deferred Stop are close together, the run settles promptly and no compaction succeeds. On the short tier, a prompt can be held at minute 4, before OMP’s ordinary decision at 4m 30s. If no prompt arrives until minute 6 and OMP refreshed the same prefix, Cachetoast can still hold it. On the long tier, the ordinary 54-minute decision is canceled on settlement, yet the 55-minute hold can precede the nominal hour. Conversely, a model advertising both tiers can produce a 1h guess even when OMP requests only five minutes.

These are source-based scenarios. The synthetic probe did not replay OMP, inspect an account or measure a cache hit, expiration, cost or quota effect. A mode’s warming eligibility says nothing about whether it sends an extension `input` event. Cachetoast’s ACP support remains limited to idle compaction (`README.md:82–90`).

## Chain of Custody

- **Author and executors** — Codex, `openai-codex/gpt-6.3-astra`, high. Separate source trace and synthetic probe, integrated by the Cachetoast-10 Work-Orchestrator.
- **Dispatcher** — Cachetoast Core Gen 6.
- **Cross-family and named reader** — OMP `@review-codex`, `anthropic/claude-opus-5-5`, high. **Readability and use** — Codex, `openai-codex/gpt-6.2-sol`, high. Exact-commit verdicts and any changed-number checks travel with the review receipt.
