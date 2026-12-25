# Collab / Chat model-round admission repair

## Production observation (2026-12-25, after PR #123)

A simple two-function code task returned partial failure, `AI_TASK_BUSY`. Its
Collab main-agent chain ended after 123,978 ms, with 1 attempted round,
0 confirmed rounds, 1 unsubmitted round, 0 tools and no confirmed token usage.
The outer chat UI displayed 37,767 tokens; that number is not the blocked
agent's token usage. The export contained only this chain error and an unrelated
WPS agent disconnect. No production database row counts were present.

## Source findings and repair

- DB009 counts READY (durable continuation) and IN_FLIGHT as "active" only for
  new tasks. A parent waiting for tools or children, or an abandoned READY
  task, consumes a model slot, while a resumed round can bypass the cap.
  DB022's narrow recycle path is useful but does not correct admission semantics.
- DB023 counts actual IN_FLIGHT rounds for every fresh or resumed round,
  under the existing actor advisory lock. The actor limit of 4 and Collab
  limit of 3 (1 reserved outer slot) are unchanged. No state, credentials,
  permission, quota, or cross-actor isolation is bypassed.
- A lost connection can prevent stream flush and leave admitted work IN_FLIGHT.
  The Worker now observes downstream cancellation/errors and settles unknown
  outcomes idempotently. If an old IN_FLIGHT round has exceeded its recorded
  server-enforced model deadline plus 60s of settlement grace, admission under
  contention can quarantine that round as UNKNOWN_OUTCOME, under row locks.
  Its history and quota reservation are retained; no automatic replay or refund.
  Missing/invalid deadline information is not eligible for recovery.
- Browser scheduler now holds local model slots until stream EOF/cancel/error
  instead of the HTTP response headers. Local queues wake on slot release;
  confirmed DB023 live-round contention is governed by the existing verified
  renewable task horizon and cancellation, not the legacy fixed 2-minute
  resource retry budget. Legacy/unknown contention remains retry-bounded.
- Admission diagnostics contain only actor-scoped scalar counts (active rounds,
  READY tasks, recovery count, schema version, queue attempts/time), not prompts
  or provider credentials. A legacy DB returns schema version 1. This also
  distinguishes lack of the migration from actual resource contention.

## Deployment

Run `db/023_chat_round_admission.sql` as database schema owner after DB022.
It is idempotent, transactional, preserves existing rows and the Worker role's
existing function-only access. No database credentials or client reset needed.
The function signature is unchanged; the old Worker works with DB023 and the
new Worker detects legacy DB009 behavior by the response's schema marker.

## Verification scope

- Local Node integration tests: real Chat/Collab routes with fixture model
  responses; stream cancellation marks unknown, scheduler holds 3 slots while
  streaming and a fourth waits, scopes/quotas remain intact.
- PGlite local SQL execution: 3 READY rows permit new child; 3 actual rounds
  reject a fourth Collab round; a resumed round cannot bypass capacity; an
  outer round can use the fourth slot; actor isolation; stale round quarantines
  as unknown retaining quota reservation; fresh/unknown rounds are not replayed.
- Same DB023 assertions added to the real PostgreSQL CI migration suite,
  including execution twice and role isolation. Local PG16 server not available.
- Real Neon state and paid model execution were not accessed or verified.
