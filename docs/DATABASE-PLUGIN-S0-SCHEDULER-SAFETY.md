# Database Plugin S0.4.1 — permit safety and reconciliation

Scope: DB02 scheduler authority only; additive migration 005, DB02 schema v5.
DB01 remains v3; DB03 remains v1; DB00 is untouched. Migration 004 is immutable.
No production database changes or feature flag activation are part of this change.

## F01 / PRD01: UNKNOWN is occupied until authoritative termination

The lease authorizes dispatch only within its deadline. A client abort, HTTP timeout,
lost response, expired lease or missing receipt does **not** establish server-side
termination, rollback, or non-dispatch. Expired grants move to QUARANTINED and
continue counting against every relevant limit. quarantineUntil is an alert
threshold, not a timeout for releasing capacity. No automatic expiration
releases quarantined work. A bare worker release/reconcile claim cannot revive or
clear quarantine. Old v4 acquire calls are rejected in v5; the new worker
uses acquire_permit_v5 and cannot acquire from v4.

A known terminal result obtained before lease expiry can release an ACTIVE grant.
An ambiguous result must be reported as unknown. In the current HTTP provider,
there is no independently authenticated remote cancellation/termination signal.
For Quarantined grants, the private DB02 owner routine
confirm_permit_termination(instance, permitId, ownerId, token, kind, proofSha256,
outcome) is an explicit operator attestation boundary, **not** a remotely
verified or automatic proof system. The restricted Worker role cannot
execute this routine, read/write the evidence table or grant itself the privilege.
The operator must verify evidence externally and retain the original proof
securely, identifying the exact grant, dispatch and authoritative terminal result
(including absence of any overlapping dispatch). An operation receipt alone is
insufficient if another attempt could still be running. A missing receipt is
never an allowed proof. Do not invoke the routine if server execution remains
uncertain. The evidence kind must correspond to actual verified evidence:
authoritative operation terminal, server terminal response, server cancellation
confirmation, or an independently confirmed server execution bound (not this
lease/quarantine timer). Atomic release is tied to exact owner/token and hash;
identical proof retries are idempotent and conflicting proof retries rejected.
No credentials, request payload or raw proof are stored in the scheduler.

This deliberately favors a blocked pool over silent over-admission. Owner
reconciliation cannot be guaranteed while the data plane/provider is unavailable.

## F03 / PRD03: bounded reconciliation reserve

Each DB01-targeted pool reserves one existing unit of its hard cap for the exact
resource.operation receipt-query class (single unit, tenant required, no write
operation ID). Ordinary work is constrained to min(hardCap - 1, softLimit,
adaptiveLimit); all ACTIVE and QUARANTINED grants count toward hardCap.
Reconciliation also applies its own tenant policy if configured. The reserve
cannot grow above one, borrow from unknown grants or bypass the aggregate cap.
A DB01 pool with hardCap=1 has no ordinary admission capacity. Other pools have
no reconciliation reserve. Owner reconfiguration cannot shrink a pool below
occupied units or retarget an occupied pool.

A completed receipt query releases only its own read permit, even when no
receipt exists. It does not resolve the original uncertain operation. An
uncertain reconciliation query itself remains quarantined and blocks that
reserve until authoritative proof; no polling, fallback or fabricated receipt
absence may free it. Pool status reports occupancy, overdue quarantine,
reconciliationRequired and reserve usage. Admission and release remain one
DB02 RPC each; the receipt query remains one DB01 RPC. Owner proof uses one
atomic DB02 RPC and is not called by the runtime.

## Rollout and compatibility

Keep flags off and stop/drain/fence all old workers before migrating. The v4
timer may already have freed ambiguous grants and allowed repeated operations.
Migration re-isolates live grants, quarantine-derived/late releases, and prior
released outcomes without a known safe terminal type (including failed).
Even if occupation exceeds the old cap, no additional capacity is admitted.
This is intentionally conservative and may require manual reconciliation of
already terminated historical work. Confirm exact terminal evidence, inspect
pool state, and deploy only with a v5-compatible worker. No cap should be
raised solely to bypass the resulting quarantine. SQL claim_job also requires a
nonempty explicit handler type list and never sweeps unsupported types.

## Verification scope

Disposable real PostgreSQL 16 with separate DB01, DB02 and DB03 identities:
migration v4 to v5 and repeated migration, legacy timer-created duplicate
operation grants, legacy failed release re-isolation, exact schema readiness,
concurrent acquisitions and bounded reserve, old worker rejection, owner-only
evidence ACL and idempotency, live DB01 SQL blocked on an advisory lock while
the client times out and the scheduler lease/alert thresholds expire, explicit
termination proof, lost-ACK receipt reconciliation, no receipt absence inference,
restricted job claims, and existing DB01/DB02/DB03 regressions. Test-only local
database and synthetic data; no live Neon or production HTTP-provider
termination guarantee has been tested.

## S0.4.1 combined checkpoint (25-PRD handover)

Review base: PR #130, d86eff57172ce039c4989597e0e4fa40cd10582f.
This checkpoint implements the eight listed scheduling corrections. No S0.5+
tasks are represented as complete. Deployment/feature activation is explicitly
outside this checkpoint.

| PRD | Implementation & local evidence | Remaining boundary |
|---|---|---|
| 01 | 005 evidence-bound quarantine; real PostgreSQL advisory-lock / client-timeout / expiry and legacy migration faults; malformed grant ACK denied | Operator must independently establish terminal proof; no automated Neon cancellation proof |
| 02 | Per-item pinned tenant/epoch/lease/authorization, independent deadline, cancel and revalidation; incompatible gateways separated; batched fault tests | Batched permit covers independent SQL statements, not a single multi-row transaction |
| 03 | DB01 reconciliation class inside total hard cap; real PG reserve test, missing receipt stays UNKNOWN | If reconciliation query itself is unknown, reserve cannot be recycled without proof |
| 04 | Bounded jittered single-waiter re-arbitration plus immediate local release pulse; separate real Node worker and PG connection reacquire on remote release, no local notification; abort/drain/ordering tested | No claim of globally strict FIFO, fairness under production multi-isolate load remains unmeasured |
| 05 | Queue, permit, combined connection/SQL/transaction budget and cleanup reserve bounded by caller deadline; confirmed-vs-unknown provider outcomes; retry budget and circuit breaker preserved | Neon HTTP cannot prove server-side SQL termination or separate transport phases; client-abort only, never declared server statement_timeout or rollback |
| 06 | Independent cron path even when DB00 sweeps fail, explicit safe diagnostics, fail-closed gateway if scheduler unavailable, bounded drain | No production cron/Neon exercised |
| 07 | Filter claims to registered types, reject invalid claims, fenced checkpoints, unknown completion not auto-failed; real PG two-node job replay fixture proves transactional DB01 operation receipt survives lost DB02 checkpoint ACK before/after commit | Concrete production outbox/backup handlers belong to later stages; each must implement target-side idempotency |
| 08 | Item counters and distinct batch physical counters; confirmed/unknown/unsubmitted adapter counts, permit-ACK uncertainty, possible/observed quarantined units; no payload logging | Adapter attempts are not a claim of exact remote SQL execution; persistent history/real cost aggregation deferred to PRD22 |

### Measured accounting

For N compatible successful reads with one shared permit and no retry, the
batch issues one DB02 acquire + one DB02 release + N DB01 query attempts.
Fault tests assert the two-item case is exactly 2 DB02 and 2 DB01 attempts,
without multiplying the shared round trips into each item. Re-arbitration adds
one DB02 attempt per actual acquire, with no DB01 dispatch until grant.
Receipt lookup uses its separate reserved unit and never clears the original
uncertain grant on absence. A lost permit ACK is flagged possible occupation
and does not start a second acquisition. Unknown DB01 remote execution counts
are not inferred from client counters.

### Test results on the integrated patch

- Disposable PostgreSQL 16.16 (local restricted roles, independent connections
  and worker thread) plus optional PGlite sequential SQL: 48/48 targeted
  Database Plugin and Database Admin tests passed; zero skips/failures.
  Command: `O2_TEST_PG_URL=<disposable-local-url> DATABASE_PLUGIN_TEST_PGLITE_MODULE=<temporary-engine> node --test backend/test/database-plugin*.test.mjs backend/test/database-admin.test.mjs`.
- `python scripts/build.py`: passed.
- `python -m unittest discover -s tests -v`: 7/7 passed.
- `git diff --check`: passed.
- Existing migration 001–004 unchanged byte-for-byte. Only DB02 needs 005.
- GitHub full CI is the next checkpoint; do not advance to S0.5 until it is
  verified. Real three-Neon verification, load/cost measurements and release
  readiness remain deferred. No production DDL, secret access or deployment.
