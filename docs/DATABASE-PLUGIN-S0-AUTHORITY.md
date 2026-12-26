# Database Plugin V1 — S0 checkpoint 2: isolated migrations and target authority

This historical checkpoint extends PR #130's read-only foundation. Checkpoint 3 advances DB01 to schema v3 and is documented in [the DB01 data-plane checkpoint](DATABASE-PLUGIN-S0-DATA-PLANE.md). It does **not** migrate an existing feature, execute production DDL, enable runtime business writes, or change DB00.

## Provisioning boundaries

New migrations live under `database-plugin/migrations/`, not legacy `db/`. They run only through a separate opt-in operator CLI. They are never invoked by Worker initialization, cron, admin UI, deployment build, or existing DB00 migration scripts.

| Cluster | Schema version | Tables/functions |
|---|---:|---|
| DB01 | 2 | Identity, migration checksum ledger, partition authority and leases |
| DB02 | 3 | DB01 primitives plus durable bootstrap registry + revision CAS |
| DB03 | 1 | Identity and checksum ledger only; backup interface reserved |

Run the CLI once for each intended cluster from a trusted, explicitly authorized provisioning environment, **not** as part of the existing application deploy. Supply secrets using that environment's secret injection. Do not put URLs in shell history, logs, source control or UI.

Required configuration:

- Existing `O2_DATABASE_URL` for local endpoint comparison only. It is not connected to by this runner.
- `DATABASE_URL_2`, `DATABASE_URL_3`, `DATABASE_URL_4` (restricted runtime identities, no schema ownership).
- `DATABASE_PLUGIN_TARGET`: exactly DB01, DB02 or DB03.
- `DATABASE_PLUGIN_ID_DB01`, `DATABASE_PLUGIN_ID_DB02`, `DATABASE_PLUGIN_ID_DB03`: unique deployment-generated UUIDs, independently recorded before provisioning; never copy an existing node UUID to a different node. The IDs are also supplied to the Worker for read-only identity verification. They are identification metadata, not authentication secrets.
- `DATABASE_PLUGIN_CONFIRM`: exact target + colon + that node's UUID.
- `DATABASE_PLUGIN_MIGRATION_URL`: separate owner credential for the selected direct (non-pooler) Neon endpoint and database; TLS `sslmode=verify-full` required.
- `DATABASE_PLUGIN_EXPECTED_DATABASE`: expected database name.
- `DATABASE_PLUGIN_MIGRATION_BUDGET_MS`: explicitly selected operator hard deadline. Each SQL statement and lock wait uses remaining time; no fixed migration timeout target.
- Command: `node backend/scripts/database-plugin-migrate.mjs`.

If current new database URLs are owner credentials, create/select restricted runtime roles and update only the three new bindings before provisioning. Do not change DB00. The CLI does not create roles, modify secrets or relax grants. It fails closed on missing or unsafe role configuration.

The script validates the selected endpoint (including pooled/direct alias normalization), excludes DB00 and duplicate configured endpoints, checks the actual database/owner, refuses legacy schemas, foreign user schemas or public relations and serializes migrations with a transaction-scoped advisory lock. The role cannot be DB owner/privileged role or inherit privileged memberships. DDL + checksum ledger commit in one PostgreSQL transaction. Re-run is idempotent for exactly matching node identity and file checksums; wrong role, node identity, migration history or privilege inventory fails closed. A transport failure during COMMIT can leave an unknown outcome: rerun the exact same target and identity to reconcile, never switch targets. Deployment endpoint comparison and a stored UUID are not independent provider physical-project attestation; operator must verify the selected Neon project/branch before provisioning. No claim of protection against an untrusted database owner.

### Registry and authority

- DB02 `register_node(expected_version, cluster, instance_uuid)` owner-only, increments global revision under row lock; duplicate insertion cannot replace existing nodes. DB02 self-registration must match local identity. Registration alone does not establish health or write authority. No removal, rebalancing or automatic promotion.
- DB02 `registry_snapshot()` returns consistent revision + registered bootstrap mappings. Worker uses deployment-owned DB02 binding, validates DB02 cluster/node/UUID/schema version in the same query, strips UUIDs from management response, compares stored mappings with configured metadata. This is not target-side verification of all nodes.
- Each DB01/02 partition authority stores epoch, lease owner, monotonic token and expiration, with an explicit per-partition maximum lease duration provided by the trusted owner. Database time controls expiry; concurrent acquire serializes by row lock. Acquire/renew/release require exact epoch and token as applicable, reject stale/expired holders. No fixed lease TTL target.
- `register_partition(namespace, partition_key, max_lease_ms)` owner-only initial registration; fencing is owner-only, one-way and increments epoch.
- `assert_fence(namespace, partition_key, epoch, owner_uuid, token)` owner-only, locks the target authority row through transaction commit/rollback. Future write functions must call this **in the same target transaction**, and validate the target identity, tenant and registered operation contract. Never treat a standalone assertion as an authorization receipt. A transfer cannot activate a new authority simply because DB02's registry entry exists. Cross-database migration, fencing cutover and lost lease acknowledgement reconciliation remain future work.
- Worker role can call identity, DB02 registry snapshot and DB01/02 lease primitives, but cannot directly read/write tables, register/fence partitions, alter schema, or register topology. The Worker HTTP adapter itself is read-only and has no lease mutation endpoints yet.

## Management UI

A successful connectivity probe may still report schema unverified, unavailable or mismatch. Only an exact configured UUID, cluster, node, and supported schema version marks schema verified. Lifecycle remains REGISTERED, not write-ready. The Scheduling tab can explicitly fetch DB02's registry revision and mapping configuration matches. No polling, background migration, or fake values. Existing general workspace nav structure is unchanged (management-only sidebar class).

## Verification & remaining gates

- Unit tests and optional embedded PostgreSQL exercise three schema variants, repeat migration, registry epoch CAS, restricted grants, stale lease and fencing.
- CI's disposable PostgreSQL service additionally checks legacy-schema guard and independent-connection row-lock serialization. It creates uniquely named disposable databases and roles, not a production database.
- Run `node --test backend/test/database-plugin-migration.test.mjs backend/test/database-plugin.test.mjs backend/test/database-admin.test.mjs`. Optional `DATABASE_PLUGIN_TEST_PGLITE_MODULE` can point to an independently installed embedded engine JS module (test only; not a production dependency).
- Real three-DB provisioning, permissions and identity verification still require authorized deployment environment. No actual production UUIDs or credentials are included.
- PRD 07, 10, 20 and 28 are partial: durable bootstrap CAS, versioned schema and target fence/lease foundations landed; global lifecycle, independent provider identity attestation, cross-node relocation, global permit arbitration, target write/operation ledger and integration remain incomplete.
- Next: register typed DB01 operations, same-transaction fence/idempotency/outbox, then durable consumption and DB02 cache/index. Keep business writes disabled until end-to-end authority and failure tests pass.
