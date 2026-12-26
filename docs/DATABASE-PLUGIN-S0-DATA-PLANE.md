# Database Plugin V1 — S0 checkpoint 3: DB01 typed data plane

Extends the isolated schema/authority checkpoint without moving any existing business feature. No production DDL or data transfer has been performed. DB00's store, schemas, scheduled work and traffic are unchanged.

## Schema and migration

DB01 schema v3 adds a **typed foundation resource catalog** with tenant UUID + resource UUID, kind, title, version and tombstone; it is not a universal JSON store or a replacement for current business tables. Future modules register their own typed schema, operation contracts, tenant authorization and partition policy. DB02 remains its separate v3 registry schema; DB03 remains v1. Version numbers are per-cluster; cluster, node and instance identity must also match.

The migration runner now selects explicit role-specific file sequences. DB01's v1/v2 SQL checksums are unchanged, so its v2 authority rows survive an upgrade. DB01 does not install DB02's Registry; DB02/DB03 do not install DB01's resource tables. See the isolated migration checkpoint for required provisioning credentials and guardrails. The new functions are explicitly granted to the restricted DB01 runtime role; table reads/writes, helper functions, topology mutation and fencing registration remain inaccessible directly.

- `resource_catalog`: typed business-like foundation records; tenant+resource key and live keyset index.
- `operation_ledger`: tenant+operation UUID unique, server-generated SHA-256 canonical payload hash and committed receipt. A reused operation ID with different payload is rejected, and a same-payload replay returns the exact committed receipt.
- `outbox`: transactional event UUID, tenant, operation, namespace, partition, resource version, authority epoch, and typed payload/tombstone. Write, receipt and outbox commit atomically. Outbox is append-only for this checkpoint; no cleanup or delivery scheduler. Event time/UUID is a scan order only, **not** a commit-order watermark (transactions in different partitions can commit out of order).
- Retaining deleted rows prevents resource IDs from being silently reused with a reset version.
- Resource catalog and event payloads may contain tenant data; they must not be logged or read by other tenants. Data retention and backup encryption are later gates.

## Internal Gateway

The trusted module obtains a gateway using `databasePluginFor(env).dataPlane({authorize})`, providing its own verified authorization function. Calls are admitted only while the plugin is started. Drain closes admission and waits for wrapper outcomes; an unknown write may still be executing at the provider, so drain is not proof of server cancellation/rollback.

The data plane is disabled by default. Explicit `DATABASE_PLUGIN_DATA_ENABLED=1` and an externally chosen hard limit `DATABASE_PLUGIN_OPERATION_BUDGET_MS` are required, in addition to a distinct DB01 binding and deployment UUID. No existing HTTP route instantiates a business caller. The separate management API is still read-only. Do not enable/migrate business traffic yet.

The caller supplies a version-1 request with UUID request ID, optional trace UUID, registered operation ID (name), mutation UUID (for writes/status lookup), absolute deadline and typed input. The trusted authorization callback receives the context, immutable contract and input metadata, returns a verified tenant UUID, authority epoch, authorization deadline and, for mutations, lease owner UUID and monotonic lease token. An application must enforce its own operation/resource permissions in this callback; the DB runtime credential is a trusted service identity, not a per-end-user credential.

| Operation | Input | Result |
|---|---|---|
| resource.create | resourceId, kind, title | committed receipt, v1 |
| resource.read | resourceId | record or null |
| resource.list | limit, optional after UUID | keyset page and nextCursor |
| resource.update | resourceId, expectedVersion, kind, title | committed receipt, incremented version |
| resource.delete | resourceId, expectedVersion | committed tombstone and event |
| resource.operation | empty input + prior operationId | committed receipt or unknown |

Tenant and cluster are never accepted in the input. Single-node route is the known DB01 binding, with a stable tenant UUID partition in namespace `database.resource`. Trusted operator registers each tenant partition and provides an upper lease bound; an authorized control service supplies acquired lease metadata. No automatic partition allocation, virtual-shard redistribution, or cross-cluster fallback. Versions and lease tokens are decimal strings in JS to avoid loss of bigint precision.

## Transaction and uncertainty

Each SQL operation uses a fixed parameterized statement. The actual target instance, cluster, node and schema version are validated **inside** the statement. A mutation takes the target partition authority row lock through the transaction, and checks lease epoch, owner, token and expiry using database time. It performs expected-version CAS, writes the receipt with canonical payload hash and inserts an outbox row in the same transaction. Same-payload receipt replay is read-only and remains available after fencing; it cannot write to a stale partition.

A known atomic rejection returns failed with an allowlisted code. Any dispatched write with a missing/invalid acknowledgement, timeout or unclassified error returns **unknown**; it is never automatically retried or redirected. An authorized status lookup can recover the durable receipt without a lease. A missing receipt is not evidence of rollback; reconcile unknown outcomes before deciding on a retry. A successful read is `ok`; successful writes and recovered receipts are `committed`. No raw exception or connection string is returned.

The effective deadline is the minimum of elapsed remaining request, authorization, and deployment resource budgets; no fixed operation target or automatic retry. A bounded page size (hard ceiling 1000) is selected by the caller. Reads/list validate active epoch on the target and use stable keyset pagination; pages are not a multi-request snapshot. There is no global scheduler or learned CRUD timeout controller yet.

## Verification

Disposable PostgreSQL integration tests perform v2 to v3 upgrade, concurrent identical operation replay, competing expected-version updates, mismatched target identity rejection, tenant isolation, restricted role denial, lost-ack reconciliation, fence rejection, tombstone validation, keyset pagination, and forced outbox failure with rollback of data and receipt. The same test suite runs against CI's disposable PostgreSQL service. Unit tests verify exact SQL dispatch, lifecycle, not-ready mode, scope validation, no retry, dynamic deadline and safe output.

## PRD status

- PRD 03/05/09/21/22/25: implemented for the narrow internal foundation namespace and single-node route. Not a production-wide data service.
- PRD 20: DB01 role-specific schema upgraded with versioned, checksummed migrations.
- PRD 10/28: same-transaction fencing used by the typed mutation, no automatic promotion.
- PRD 23/24: static tenant partition only; virtual-shard mapping versions and transfers pending.
- PRD 11–19: business traffic telemetry and global/adaptive execution remain pending.
- PRD 26–39: DB02 state/cache/index, durable consumers and DB03 backup/restore remain pending.
