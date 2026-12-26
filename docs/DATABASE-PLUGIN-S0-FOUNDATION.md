# Database Plugin V1 — S0 foundation checkpoint

Base: main `838ff6f5ab016fd4a002fa833542e4edef130bba`. Design reference: Database Plugin V1 50 PRD v2 and HTML V12 (visual direction only). This is the historical first checkpoint: an incremental, read-only foundation, not the complete 50-PRD release. For the subsequent isolated migration and authority implementation, see [checkpoint 2](DATABASE-PLUGIN-S0-AUTHORITY.md).

## Deployment and isolation

| Logical cluster | Worker binding | Initial node | Purpose |
|---|---|---|---|
| DB00 | O2_DATABASE_URL | Existing | Existing authentication, logs and all business functionality; no migration |
| DB01 | DATABASE_URL_2 | DB01-01 | Stateless data plane, future durable CRUD |
| DB02 | DATABASE_URL_3 | DB02-01 | Stateful control, cache, index |
| DB03 | DATABASE_URL_4 | DB03-01 | Backup/restore interface reserved |

Existing DB00 credentials, schema, SQL migrations, store, scheduled work and business routes are unchanged. Management uses the existing admin session validity checks (DB00 reads); it never uses DB00 as a new-plane fallback. Newly configured secrets are never copied to a response or log. On-demand bootstrap uses only known bindings. It rejects duplicate endpoint/database configurations including pooled/non-pooled variants and common DB00 aliases. This is configuration-level isolation, not proof of physical database identity; actual schema identity verification and durable authority fencing are required before enabling writes. Health only proves successful read-only connectivity, never schema readiness.

No schema is created and no write path exists in this checkpoint. A missing or malformed new binding does not affect the original application. Optional deployment rollback: set `DATABASE_PLUGIN_ENABLED=0` to reject management endpoints while preserving original login and logs. No new secret value is committed.

## Code boundaries

- `backend/src/plugins/database/registry.mjs`: bootstrap metadata, public DTO, known duplicate endpoint guard.
- `provider.mjs`: fixed read-only Neon HTTP probe; no unrestricted SQL, write, transaction, server cancellation or connection pooling claim.
- `adaptive.mjs`: dynamic probe deadline from observed p95 and tail variation; cold start or failed last probe uses the safety ceiling. `DATABASE_PLUGIN_PROBE_BUDGET_MS` is optional and accepts a positive integer through 30000 ms; absent means 30000 ms as a hard bootstrap safety ceiling, not a constant learned target. At most 512 local probe observations (memory safety ceiling); no global rate or concurrency claim.
- `index.mjs`: lazy lifecycle, deny-by-default management operation registry, node-specific single-flight admission, bounded local telemetry. No retries or fallback.
- `database-admin-api.mjs`: existing POST + same-origin + admin-only session checks before and after management operations. No new public SQL routes.
- `ui/database-management.mjs` and CSS: lazy mount in the existing workspace; five tabs, local chart filter and empty states, semantic palette-derived status colors, static segmented ring, independent scroll. Only cluster and health-probe metrics are operational. State/index and backup show Not enabled.

## API

All endpoints accept JSON POST with existing admin cookie and same origin.
- `management-overview` with empty object returns bootstrap metadata, lifecycle, configuration, unknown health, feature availability and probe policy.
- `management-probe` with node ID returns status and observation time. Only the requested configured node is queried; no automatic cross-cluster failover.
- `management-metrics` accepts metric (latency, requests, errors, timeout), module (health), cluster and node (or all), from/to (epoch ms). This is bounded raw current-isolate probe telemetry, not persistent historical aggregation; empty means no samples in this isolate. Counts are per probe observation, not global counts or time-bucket totals. The chart explicitly labels its Worker scope.

The UI displays last observed status with timestamp rather than claiming continuous real-time health. Refresh clears prior displayed observations; no polling or fake metrics. No automatic health checks run on page load.

## PRD coverage and gates

| PRD | Scope in this checkpoint |
|---|---|
| 01 | Source review and DB00 isolation guard; no schema or production data changes |
| 02–06 | Initial lifecycle, minimal management registry, health-only adapter and versioned response, three static bootstrap bindings |
| 07–10 | Initial static Registry only; no durable CAS, dynamic node lifecycle, sharding or fencing |
| 11–18 | Local passive probe telemetry + adaptive **probe** timeout and per-node admission; no full scheduler, retries, batch, global controller or learned persistence |
| 19–39 | Not implemented; durable control, schema, transactions, data plane, state, cache, outbox, backups and restore are future gates |
| 40–41 | Current-isolate raw samples only; no persisted history or aggregate metrics |
| 42–46 | Minimal read-only authorized management API, initial five-tab UI and chart; full multi-node topology/writes, persistent metrics and production acceptance pending |
| 47–50 | Initial secret and authorization unit/regression coverage; real three-DB/live verification, CI/browser acceptance, global security and release gates pending |

## Verification

Run `node --test backend/test/database-plugin.test.mjs backend/test/database-admin.test.mjs`, `python scripts/build.py --worker-only`, and `python tests/database_admin_ui.py` (Chromium and Worker fixture). The browser fixture uses a mock health provider and no real credentials. The test covers admin login/logout, initial unknown node state, verification, real chart switching, six languages, narrow/wide viewports and representative custom themes.

Before enabling business operations: provision role-specific schemas using explicitly targeted deployment migrations, validate physical identities and grants, persist Registry/authority epoch and apply target-side fencing, implement operation ledger and outbox, demonstrate failure and concurrency tests. Do not route production traffic or write until those gates are met.
