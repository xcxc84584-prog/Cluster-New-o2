# Database Plugin S0.6 — PRD13–14 checkpoint

Base: PR #130 S0.5, commit b3afb846b5960b3bdf52f86c2446bd9d2eeeba65, required GitHub checks 4/4 passed. This checkpoint implements synchronization foundations only, not business migration or complete backup/restore.

| PRD | Implemented | Test evidence |
| --- | --- | --- |
| 13 | DB01/DB02 transactional outbox INSERT triggers atomically create a durable delivery row per registered consumer. Per-event leases and ownership tokens, independent consumer progress, at-least-once delivery, exact target receipt and event identity. DB02 applies to the derived versioned index in the same transaction as the dedup receipt; DB03 appends its own journal/receipt. No cross-database atomicity assumed. | Real PG source tests on both clusters, delayed commit after later event consumed, duplicate and conflicting payload, out-of-order events, rollback of index/receipt, stale lease/owner, tenant/source isolation; three separate database end-to-end test with actual commit/lost response and replay. |
| 14 | Separate DB01/02 × index/backup lanes, adaptive bounded claim size using observed latency/backlog/deadline, bounded retry and poison isolation, explicit owner replay, optional exact write backpressure, retention only when both fixed consumers registered and confirmed and their retention windows have elapsed. | DB03 failure does not stop DB02, no source ACK after target uncertainty, DB03 recovery and duplicate receipt, poison and owner replay, cap rejection/rollback, cleanup gate, and restricted ACL. |

## Migration and deployment boundaries

- Append-only **DB01 004-sync-source.sql (v4)**, **DB02 007-sync.sql (v7)**, **DB03 002-sync-journal.sql (v2)**. All existing SQL checksums unchanged, no DB00 schema or route changes. Use existing explicit isolated per-cluster owner runner. No production credentials or SQL accessed.
- Synchronization requires existing scheduler and new `DATABASE_PLUGIN_SYNC_ENABLED=1`; absent flags mean no sync SQL through Worker scheduled execution. The admin route still has no sync write operations. Existing DB00 sweeps remain independent.
- Explicit operator setup: register `index` and `backup` on each source with retention windows, review the historical queue backfill before enabling (registration locks source writes while establishing coverage); optionally configure source capacity. Register source identities and authorized tenant/source pairs on both targets, initialize DB02 index generations, and provision the shared `db01.data`, `db02.state` and `db03.sync` authoritative permit pools. No implicit cross-tenant registration, source replacement, cutover or secret lookup.
- A delivery row is the durable checkpoint. We deliberately **do not** advance a timestamp/sequence watermark: a transaction that commits late is independently discoverable. Retention requires both consumers' ACK and their own retention windows; owner-only `sync_cleanup` deletes a bounded batch, leaving the mutation receipt intact. Owner-only `sync_replay` returns poison entries to pending; failed/unknown apply never marks ACK. Automatic pruning is not enabled; operators can call the restricted owner routine after reviewing retention.
- DB02 stores canonical SHA-256 and necessary event identity metadata rather than a second full resource title/payload. Credential reference and secret content are not in DB02 state outbox payload. State projections use deterministic typed IDs with a collision guard; state projection status is the event action, never an authorization decision. DB03 stores only the validated typed event journal in this stage; not a full consistent backup, encryption/restore implementation or recovery point claim.
- Runtime applies all DB02 source/index work through the existing DB02 state pool, DB01 source through the DB01 data pool, DB03 target through its own pool. One physical SQL RPC consumes one permit lifecycle; a claim plus target apply plus finish costs three data RPCs plus six permit RPCs for a one-event batch (claim amortizes across batch). No DB00 fallback, no unconditional remote polling, no per-event extra status query. Four independent lanes per enabled scheduled tick; bounded status scans report exact counts up to 1000 and explicit lower-bound flags above that. Provider cancellation is still client-only; unknown capacity remains quarantined until authority proof.

## Remaining boundaries

No production provider/Neon performance, cloud cost, cross-region fault recovery, full backup/restore or staged business consumer migration is claimed. S0.7 onward requires this exact checkpoint's CI to pass first. The owner must review maintenance registration, retention and capacity before activation; no default production changes.

## Local checkpoint results

- Disposable real PostgreSQL 16.16 + PGlite: `node --test backend/test/database-plugin*.test.mjs backend/test/database-admin.test.mjs` with private fixture URL and module: **67 passed, zero failed, zero skipped** (9.81 seconds total in the final fixture).
- `python scripts/build.py`: passed.
- `python -m unittest discover -s tests -v`: 7/7 passed.
- `git diff --check`: passed. GitHub four-job acceptance on the new head is pending.
- Fixture timing is not a production Neon benchmark. DB03 journal intentionally excludes sensitive state credentials. Existing DB00 remains untouched.
