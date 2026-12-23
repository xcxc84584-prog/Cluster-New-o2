# Imagine × ModelServer × Usage & Billing: implementation audit
Base: `b0c61bc3495c950912053798085238af8af1ef70` (PR #110). This document distinguishes local fixture measurements from production measurements; none of the fixture keys or images is a live paid provider result.

## PR-01: existing architecture & duplicate audit
| Component / function | Decision | Data flow / boundary |
|---|---|---|
| `modules/chat/linker.mjs` createChatLinker → describeCall | REUSE / FIX | per-run tool call IDs, normalized repeat signatures, fixed maximum repeated tools and checkpoints; no HTTP at parser, no Neon |
| `modules/chat/wps-linker.mjs` describeCall, toolFailure | REUSE / FIX | registered command path and schema validation; deterministic failure cache; no raw key or prompt in audit |
| `modules/plugin-core/registry.mjs` | KEEP | authoritative command metadata, Chat schemas, command tree and MCP metadata; no duplicate registry/parser |
| `modules/plugin-core/gateway.mjs` dispatch | REUSE | explicit fail-closed authorization and live guard, quota hook, operation ID, event chain; gateway does not send provider HTTP itself |
| `modules/chat/plugin-host.mjs` createChatPlugins | FIX | actor/room task ledger and atomic attachment publication; reuse existing worker bridge pattern |
| `modules/imagine/adapter.mjs` createImagineHandler | FIX | original production error before upstream call when no provider function injected; local image validation and ref storage remain authoritative |
| `modules/chat/panel.html` createRoomPlugins | FIX | production originally injected only window.clusterPluginProviders.imagine; browser-native web fallback also looked at an unset flag and unbound config identifier; bind provider to originating run's configuration |
| `backend/src/plugins/chat-api.mjs` runChatRoute | REUSE / ADD | exact Origin and hashed session + actor binding; existing model config and server key boundary; provider request on trusted Worker, not direct browser fetch |
| `modules/web/native-search.mjs` executeNativeWebSearch | REUSE / FIX | official native protocol adapters, bounded response, attempt limits, AbortSignal, no new search API |
| `modules/web/engine.mjs` createWebHandler | REUSE | cache and singleflight, no physical submission for cache hits; logical operation not equivalent to vendor billed search count |
| `modules/chat/usage-ledger.mjs` | REUSE / ADD | existing encrypted IndexedDB actor ledger independent of chat deletion; no additional cloud polling or duplicate billing price store |
| `backend/src/google-store.mjs` / `backend/src/log-contract.mjs` | KEEP | existing identity, exact model-round quota and structured audit; don't add a parallel log system or estimate missing token usage |
| PluginServer, external search, cross-server cost routing | OUT OF SCOPE | none introduced; no price estimates |

### Evidence of the initial Imagine failure
User's single production screenshot: 136 ms, `IMAGINE_PROVIDER_UNAVAILABLE`, 12,295 task tokens. At the base commit, `createRoomPlugins` provides only externally injected Imagine adapters; `createChatPlugins` passes null if absent, and `createImagineHandler` rejects before HTTP. The observed task total cannot be attributed solely to that error. The native web setting `O2_NATIVE_WEB_SEARCH` does not by itself enable Imagine.

### Resource boundary
The original Chat token records describe model usage, while tool-specific provider search events represent different units. Keep exact token counting unchanged and never add search counts to token totals. Persist only validated, scoped search receipt metadata, not query text or credentials. Missing historic (or unobservable) search counts are not zero. Provider outcomes that may have been billed but could not be observed must remain unknown, especially cancellation/transport failure.

## PR-09: capacity model and evidence
Official limits as read on 2026-12-24 Taipei:
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/): Free 100,000 incoming requests/day, 10ms CPU per request, 128MB per isolate, 50 subrequests per invocation; network waiting time is not CPU time.
- [Neon plans](https://neon.com/docs/introduction/plans): Free 100 CU-hours/project/month, 1 GB storage/project, 5 GB public network transfer/project/month, autoscaling up to 2 CU. These are plan limits, not this account's observed current consumption.
- `backend/wrangler.toml`: Workers assets, worker-first routing and keep_vars=true; 5-minute cron (288 invocations/day if uninterrupted). `CHAT_POLICY`: max 24 active chat requests, 16 streams, 16 MiB buffered body, 32 MiB provider stream, 20 MiB attachment. `IMAGINE_WEB_POLICY`: 60s Imagine timeout, native search 25s, max 2 retries. Additional provider-output bounds apply to new adapter.
- Real public Worker /health check from the runtime, 3 requests: all HTTP 200, 135 response bytes each; wall times 3.111, 2.157, 2.677 seconds (median 2.677 seconds). Includes network and proxy. This does **not** measure actual image generation, Worker CPU, Neon queries/compute, or token billing.
- Existing test runner can exercise the real local routing and record mock provider/DB calls rather than make billed requests. Production provider access, quota account data, Cloudflare account analytics CPU and Neon account compute are unavailable to this test environment; no live spend without credentials/approval. These remain **UNMEASURED_EXTERNAL**, do not turn into fabricated capacity.

Capacity formula, align time windows: daily Worker ceiling `floor((100000 - other daily requests) / incoming task requests)`; monthly Neon compute ceiling `floor((100 - other monthly CU-hours) / measured CU-hours per task)`; monthly egress ceiling `floor((5GB - other monthly public transfer) / measured DB bytes per task)`; instantaneous throughput additionally constrained by 10ms CPU/request, memory, subrequest and provider per-minute/concurrency bounds. Use min only after converting all applicable quotas into the same time window. Without actual per-task CU/bytes/provider quotas there is no defensible numeric overall task capacity. Do not treat SQL function calls as internal SQL statements or CPU durations.


### Provider contract verification (official source)
[OpenAI Image generation guide](https://developers.openai.com/api/docs/guides/image-generation): direct Images generation uses `POST /v1/images/generations` with bearer key, separate image model, prompt, size, format, quality, and base64 result. The guide explicitly records shutdown of pre-GPT-Image-2 models (GPT-Image-1 on 2026-10-23); do not default to those models. Current documented Flare/Sunburst families support ordinary raster outputs and common square/portrait/landscape sizes. Real account/model access remains unknown until an actual authorized call; no fallback to the service's shared text-token budget.

### Search fixture measurement (local; actual route with stub upstream/DB)
| Path | Browser requests | Browser request / response bytes | Provider requests / responses bytes | DB methods |
|---|---:|---|---|---|
| Standalone native search (success) | 1 | 199 / 1,445 (receipt 584) | 1: 156 / 264 | session 1, chatUsage 1, recordSystemEvent 1 |
| Inline hosted search (success) | 1 | 338 / 1,693 (receipt 595) | 2: input_tokens 5,880/18; responses 6,008/313 | session 2, chatUsage 1, beginChatRound 1, finishChatRound 1, recordSystemEvent 1 |
| Standalone 429 then success | 1 | varies | 2 observed submissions | session 1, chatUsage 1 (plus existing audit where enabled) |
The extra search receipt adds **0** new Neon methods to these paths. Local one encrypted IndexedDB put per unique returned event. No schema migration. The database method counts are distinct from SQL counts: member session, chatUsage, beginChatRound, finishChatRound each invoke one SQL statement; visitor session can execute a lookup and visitor touch beyond the member path, and recordSystemEvent can incur a one-time dictionary availability check. Actual DB transfer and query CPU/CU are not measured. Standalone search retains its existing quota behavior, does not change the existing text-token totals.

### Optimization priority and verification
| Priority | Original behavior | Change | Verification / limit |
|---|---|---|---|
| Critical | Missing image provider, 0 useful image requests | Explicit authenticated BYOK adapter through existing Chat route | Full fixture produces attachment; real supplier access not verified |
| High | Deprecated image model would fail even after connecting provider | Use current documented GPT Image models, distinct from chat model | Static preflight and provider error tests; key capability UNVERIFIED |
| High | Duplicate attempts on deterministic unavailable/unsupported/config errors | reuse per-task failure signatures and bounded operation receipts | No blind retries; receipts per isolate plus durable local ledger, not distributed exactly-once |
| High | Pure JS digest over large images | reuse header/limits validator and compute Worker digest with native WebCrypto; compare digest on client | Same SHA-256 and validated dimensions; observed local before/after below |
| High | Repeated counting across SSE/adapter/UI | event-ID dedup under existing actor-local write lock, explicit physical-vs-observed count, no new Neon request | Local Node and true multi-tab Chromium fixture |
| Medium | Redundant parser allocation | candidate static flag/path cache measured; not retained because local median throughput did not improve | unchanged authoritative parser, no weak validation |
| Medium | New history UI could force other database reads | use existing encrypted ledger and date range filtering, local-only | no new SQL, no polling |
| Low | Additional amount estimate | intentionally excluded | "Not recorded" / unknown, no new price estimates |

For reproducibility run `node --expose-gc scripts/imagine-model-usage-benchmark.mjs` in the checkout. It measures local requests/sec, p50/p95/p99, process CPU and heap delta of actual Parser, Router, Gateway, ModelServer store, provider preflight, billing and structured log functions. Gateway has explicit test authorization and a fixture handler. The 1,000-event aggregation benchmark measures one aggregate/CSV request, not one event. The old checkout does not implement the new image preflight or search ledger, so comparison of nonexistent functions is N/A rather than infinite speedup.

## PR-10: Twelve Standards
| Standard | Code / validation method | Result and remaining limit |
|---|---|---|
| 01 Classification / chunks | existing `image-validator.mjs`, `adapter.mjs`, attachment refs and local usage ledger | bounded raster transfer, binary headers and digest; no full streaming compilation claim |
| 02 Storage / history | `plugin-host.mjs` publication/rollback, `usage-ledger.mjs` actor shards | fixture persistence, deletion, reload and export; local storage is not cross-device billing |
| 03 Validation | static model catalog, image response bounds and metadata/digest, search receipt allowlist | local provider error, malformed response and actor tests; actual API credentials unverified |
| 04 Safety | existing actor-bound authenticated route, fixed upstream origin, redacted diagnostics, encrypted billing | fixture forged actor/request, key redaction and permission tests; no production account access |
| 05 RWXDA | existing Gateway authorize/guard, per-room context; not a new permission engine | local deny and existing 32 RWXDA combinations; revocation can stop publication, cannot un-send provider operation |
| 06 Transmission | bounded Worker image bytes/concurrency, abort and timeout, existing transport | fixture cancellation and concurrent calls; real Worker isolate memory/CPU not measured |
| 07 Checkpoint / idempotency | existing task ledger and scoped call ID, bounded Worker receipts; billing unique event ID | local same-operation replays blocked; no cross-isolate distributed image settlement and no exact count if response receipt lost |
| 08 Task | existing Imagine handler and worker bridge; usage receipt from actual submission boundary | separate units, no duplicate gateway/task engine |
| 09 Adapter | model/capability resolution distinct from image data validation; existing OpenAI native image adapter | official protocol verified against fixtures; no unsupported provider substitution |
| 10 Plugin lifecycle | existing Plugin Gateway, trace, task end and ability to cancel | local lifecycle and publication; actual remote response/abort timing unverified |
| 11 MainCore / Linker | `IMAGINE_WEB_POLICY`, existing room-bound config, tool replay limitations | preserves tool schema, actor context and bounded local resource policy |
| 12 Unified log | existing structured transmitter/system audit, sanitized receipt fields | fixture secret redaction and error classification; production log completeness/analytics remain unverified |

## PR-12: rollout
No new SQL. Merge only after Verify and Chromium are green. Existing `O2_NATIVE_WEB_SEARCH` controls native web, not image generation. Image generation uses the originating room's personal OpenAI ModelServer API key; the shared system chat key is intentionally unavailable for image generation because shared token quotas do not account for image charges. A static capability match is not verified key access. No new required Secret for BYOK. Test a single generation in a room with an eligible personal key after production deployment; actual vendor billing and authority should be checked separately. Do not use the local fixture's credentials.

### Imagine fixture measurement
From the authenticated Chat route integration fixture: one Worker image request, request body 485 bytes, one upstream image generation request (137 bytes), ~413-byte response for a 1×1 PNG fixture; DB method counts: 1 session lookup, 1 audit write, 0 text quota queries/writes. This does not represent full vendor image bytes or latency. At the theoretical Cloudflare request-only ceiling and ignoring all other traffic, one standalone image operation would consume one invocation (not including preceding/following chat model rounds). A typical tool-driven task additionally uses two model rounds, so three Worker requests imply at most floor(100000/3) = 33,333 tasks/day at the request ceiling before other traffic, cron, CPU, bandwidth or provider limitations. This is a **request-only ceiling**, not supported production throughput.

Local fallback decode + hash benchmark (synthetic byte payload, Node; native `Uint8Array.fromBase64` unavailable in this local runtime):
| Payload | Original synchronous decode/hash | Optimized bounded decode/native WebCrypto hash | Median speedup | Optimized process CPU |
|---|---:|---:|---:|---:|
| 1 MiB | 30.80 ms | 7.67 ms | 4.02× | 7.77 ms |
| 4 MiB | 101.43 ms | 27.30 ms | 3.72× | 27.38 ms |
This preserves format, structural validation and SHA-256 integrity. Actual workers may have native decoder support. The large fallback case exceeds the Free plan's 10ms CPU allowance in this local benchmark, and even the 1 MiB case omits the rest of the request processing; don't advertise 8MiB or 4MiB as proven Free runtime support. The resource cap is a safety bound, not a performance claim. Default is a 1024×1024 image, with explicit bounded options.

### Integrated local algorithm benchmark
Node v24.24.0, Linux x64, local shared runner; results vary with concurrent tests and garbage collection. Microbenchmarks do not include network, IndexedDB I/O or real provider time. Heap delta is not peak memory. Unchanged algorithm differences are noise, not a claimed improvement.

| Algorithm | Before requests/s | Integrated requests/s | p50 µs | p95 µs | p99 µs | process CPU µs/request | heap delta KiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| parser | 49189 | 60955 | 6.38 | 11.78 | 91.89 | 24.65 | 3977.8 |
| router | 77350 | 72965 | 8.07 | 10.80 | 41.90 | 26.02 | 3946.9 |
| gateway_mock_authorized | 19568 | 20307 | 22.00 | 57.52 | 518.42 | 86.64 | 2357.8 |
| modelserver_config_local | 37696 | 41923 | 9.89 | 14.82 | 55.90 | 26.26 | 2076.0 |
| native_web_preflight_local | 121798 | 255377 | 2.86 | 4.82 | 20.11 | 6.04 | 965.9 |
| structured_log | 86072 | 209271 | 3.51 | 5.23 | 22.88 | 7.61 | 804.3 |
| imagine_preflight_local | N/A | 741316 | 1.17 | 1.34 | 1.81 | 2.81 | 270.2 |
| usage_counter_1000 | N/A | 454 | 1688.02 | 4886.30 | 8658.20 | 2188.32 | 965.1 |
| billing_aggregation_1000 | N/A | 227 | 3366.31 | 7619.20 | 15717.40 | 4937.63 | 7319.0 |

Search accounting is limited to observed standalone/native Chat receipts; hosted model tool output is an observed count, not a guaranteed provider-internal bill. A process that loses its browser receipt before commit cannot report an exact count; no durable server billing ledger introduced. Manual Web CLI outside the Chat provider bridge does not create local Chat billing rows. No raw session cookie/digest exported; session_id is null where no safe opaque session ID is exposed.

### PR-11 integrated validation (executed)
- Full local Node suite: **283 tests, 277 passed, 0 failed, 6 skipped** (PostgreSQL-only tests without a test database).
- Targeted Imagine, Chat routing, search accounting: **18/18** passed after final tool suppression and usage meter changes.
- Build `python scripts/build.py`: exit 0. Python build tests: 7/7.
- Real local Chromium: `imagine_web_ui.py`, `usage_global_ui.py`, `chat_ui.py`, `chat_stream_ui.py`: all exit 0. Includes fixture image generation without test-provider injection in the Chat host, exact Chinese user request, viewer and persistence, separate tabs and existing quota/resend and streaming behavior.
- Successful provider image tokens and confirmed calls are tracked separately in the run resource audit, with preflight elapsed samples only where observed; when a failed provider operation has no usage report, mark it unreported. Existing model token totals remain unchanged. Once a deterministic image failure is confirmed, a previously listed command catalog is not fetched again within that task (tested). New user-initiated tasks are unaffected.
- Live-image API calls were not made. Real provider key validation, actual Worker CPU/memory under image load, live Neon compute/egress, physical device memory, and distributed replay across Worker isolate restarts remain unverified. CI and production deployment must be checked after PR creation.
