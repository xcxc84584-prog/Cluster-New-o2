# V27 — AI model configuration and resource profiles (configuration protocol 2)

## Architecture and audit (base V26)

- P: previously the Worker chat route owned the request/output/history/round limits, the browser Linker separately owned the round and tool loop, and the Artifact service had separate size/count limits. The model choices and reply toggle were duplicated in the panel and provider route. `modules/core/ai-main-core.mjs` is now the shared static MainCore AI parameter domain; the Worker MainCore re-exports it. `ai-profile.mjs` is its public, pure validation/lookup API, not an independent parameter table. The build ships the same files to the browser. No secret or mutable user preference is defined there.
- V: registry validates level ID, version, model mode and API identifier; the effective budget is the minimum of the level target, application hard cap, and available explicit provider/account restrictions. Invalid supplied restrictions fail closed. Model IDs use the existing API mappings; the web model's runtime server binding remains authoritative. A custom model uses the existing OpenAI origin and the model retrieval endpoint for verification.
- DS: existing Google/visitor Session and room ownership, WPS RWXD/QUERY/AUTO and Artifact authorization remain independent gates. Keys remain in the existing encrypted actor credentials store; no key is put in the task database, configuration log, or public MainCore. The web key remains a Worker secret.
- S: room config and preference revision in encrypted IndexedDB (AES-GCM, bound to actor/record identity), existing room lease and actor mutation lock; profile protocol v2. Explicit old reply-off state maps to none; the previous model selection/credential is retained dormant. Existing room records are not replaced by default preference changes. New rooms inherit the default. No transcript/file migration or destructive schema upgrade.
- T/P: existing chat provider interface and Linker handle the stream, serial model/tools, task deadline and cancellation; server admission/round completion use transactional PostgreSQL functions. Immutable snapshot is server-resolved, actor/room/task scoped; continuation digest and sequence prevent replay. A suspended browser task may offer local resume **only** from a durably recorded ROUND_READY boundary, with the same config revision and live authentication. Provider streams are not resumed; a new model request begins at the next round. An ambiguous model/tool operation is not blindly retried.

### Platform constraints and actual effective limits

The level table in MainCore is the requested target, not an assertion of support. Numeric application hard caps are intentionally conservative, based on existing V26 limits and new bounded task admission. The provider may impose smaller context, output or rate limits; its exact access and constraints depend on the selected API ID and credentials. The GET model verification endpoint proves access/ID, not the context window or streaming capability. Unknown provider context is not treated as unbounded: the application bounds bytes/messages/output and the provider may reject the context. Tokenization is provider-dependent; the byte cap is not an exact token estimate. Web account quotas remain a separate atomic admission reservation.

| Resource | Application hard cap | Reason |
|---|---:|---|
| Output | 2,048 tokens/request | Existing provider request policy; larger outputs not certified |
| Model rounds | 12 | Existing serialized model/tool loop |
| History | 500 messages | Existing chat cap; continuation separately bounded |
| Request and upstream stream | 2 MiB | Existing request/stream envelope; bounded memory and transport |
| Tool calls | 64/task; 16/response | Conservative CPU/transport backpressure; WPS mutual exclusion retained |
| Artifact | 512 KiB/file, 8 MiB/room, 48 documents | Existing encrypted storage and artifact caps |
| Model timeout | 180 s | Existing request deadline, not guaranteed stream lifetime |
| Task timeout | 15 min | New conservative bounded task lifetime, not a Worker execution guarantee |
| Active tasks | 4/actor | New server admission backpressure |
| Repeated identical tool signature | 3/task | New loop protection |
| Task metadata retention | 7 days | Bounded PostgreSQL state, scheduled cleanup |

L0 disables all tools. L1–L7 retain their lower level limits where below the hard caps; several high levels intentionally converge. INF only removes profile restrictions while retaining every hard cap, quota, timeout, cancellation, and permission check. Actor admission uses the existing quota table; unavailable actual provider usage retains reservation rather than fabricating a value. Unknown telemetry fields remain null.

References checked for platform constraints: [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [MDN storage quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria), [OpenAI Responses API](https://platform.openai.com/docs/api-reference/responses), [OpenAI models API](https://platform.openai.com/docs/api-reference/models), [Neon connection pooling](https://neon.com/docs/connect/connection-pooling). Actual Neon load, quota headroom and provider/credential/model-specific output/context limits have not been verified in production.

## Command tree and compatibility

No new public CLI/MCP verbs, no change to command schemas, and no change to RWXD rights. The existing `wps` and `artifact_cli` remain registered tools; the internal chat Linker applies profile resource budgets before invoking those APIs. Artifact file/room budget applies to AI calls, not manual editing. Browser storage is local, not a server security authority for the user's own local filesystem. The Worker does not thereby gain access to mounted or cross-room data. Server model admission rejects arbitrary client limit fields and a protocol mismatch; existing open tabs need reload. Existing Command Core registry remains the canonical command tree.

## Deployment / rollback

1. On the intended independent Neon database, verify migrations 001–008 have already been applied. Back up database/verify deployment environment. Execute [009_ai_profile.sql](../db/009_ai_profile.sql) as the migration owner in Neon SQL Editor; it is additive/transactional. It creates `cluster_o2_chat.ai_tasks`, `ai_rounds`, expiry index and four SECURITY DEFINER functions with restricted grants to `cluster_o2_google_worker`, without granting direct table access or changing existing quota, auth or chat data. The worker role remains non-admin.
2. Check `SELECT to_regprocedure('cluster_o2_chat.cancel_ai_task(uuid,uuid,uuid)'), to_regprocedure('cluster_o2_chat.sweep_ai_tasks(bigint)');` and verify the worker role can execute the functions but not directly read the task tables. Apply 009 before deploying V27; old Worker is compatible with leaving the new tables in place.
3. Run `python scripts/build.py`, `npm --prefix backend ci --ignore-scripts`, `npm --prefix backend test` and the GitHub checks. Use the existing Worker deployment process from `backend/`; no new secret required. Existing OPENAI_MODEL/OPENAI_API_KEY (or prior O2_CHAT_WEB_MODEL/O2_CHAT_WEB_KEY) and database bindings must be configured. Do not put keys in the repository or logs. Existing five-minute cron sweeps expired task metadata. Pages remains the launcher.
4. In staging, reload existing tabs. Verify five model modes and nine levels, real custom model GET verification and responses with an authorized credential, quota independence, revoke while running, abort and resume a confirmed tool round, no duplicate write after lost receipt, and browser/Neon load. Only deploy/merge after release gates are satisfied.
5. Roll back Worker/assets together to previous release if needed; leave the additive tables intact. Old clients ignore extra configuration metadata. **V26 does not know the custom mode or protocol-2 profiles**: before reverting, export chat data using existing local tools and avoid editing affected custom-model settings in the old UI. Do not drop new task tables while V27 tasks remain active. No downgrade migration is executed automatically.

## Verification boundaries / remaining deviations

- Tests include mocked OpenAI transport, forged client limits, levels, model mappings, permission revocation, duplicate/continuation checks, configuration/credential migration, Artifact limits, browser UI and SQL integration fixture. These are not real API or live deployed Worker tests.
- Safety-critical task admission/completion is persisted before continuation. Existing centralized system/user audit services remain in use. End-to-end distributed trace/span completion and mandatory dedicated telemetry retention policies are not fully closed; existing system audit transmitter is best-effort. Queue waiting telemetry is null when unavailable.
- The concrete Linker executes causally dependent operations serially; general-purpose parallel DAG scheduling, join/conditional rule persistence, arbitrary cross-Plugin recovery and independent Plugin uninstall verification are not provided. The existing single WPS task/permission semantics are unchanged.
- Operation receipts are durable at supported boundaries; pending side effects are UNKNOWN_OUTCOME, not automatically retried. Local checkpoints are not a complete cross-device recovery service, and provider-native stream continuation is not claimed. Production Neon, real model IDs/credentials, browser/Worker long-running behavior, high-load/fault-injection and real multi-device permission revocation remain release gates. No claim of full twelve-standard conformance until these are verified.
