# Chat / AI PRD50 — audit after PR #135–137

Baseline: main `df78893c8fcaa72000218681830e8e97ddcbff45`.
Scope: Chat/AI only; existing WPS/LPS/VLI/MCP/Collab authority and foreground capability remain unchanged. PR #135 introduced DB02 authority and the runtime contracts. #136 retained provider metric cleanup. #137 repaired durable inline round continuation and the pre-HTTP submission fence. This follow-up does not claim that those production fixes prove durable background acceptance.

## Findings and repairs

| Priority | Finding | Repair |
|---|---|---|
| P0 | 60-second runtime lease could expire during a 10-minute model round | Bounded 15-minute fence, profile/task deadline, expired/unknown quarantine; forbid replay from submitted/unknown state |
| P0 | Exact Web input count missing from background reservation; BYOK could fall back to shared key | Strict actor/session credential selection, exact input count + output budget, atomic quota reservation; no key fallback; real usage only |
| P0 | Two submissions/late success after cancellation possible; terminal event and settlement separate | DB02 015 guards round and checkpoint CAS, atomic terminal tail, pre-submit cancellation releases only provably unsubmitted reservations |
| P0 | Subscriber disconnect or metric cleanup can leave uncertain permits | retain bounded DB submission/settlement and metric promises in Worker lifecycle; preserve unknown paid outcomes |
| P0 | Cloud Run entrypoint without a dispatcher falsely accepted work | return unavailable; verify task-specific dispatch acknowledgement; never fail over a submitted/unknown model request |
| P1 | Background status exposed internal snapshot/fence | safe projection, actor and room checks; explicit BYOK consent and session revalidation |
| P1 | Pause/inject acknowledged without durable action | return explicit unsupported capability, not fake success; local task pause remains separate |
| P1 | Runtime parameter catalog was not passed to normal Chat request | share existing admin registry with Chat; bounded stale configuration for authoritative submissions, no new UI |
| P1 | DB02 expired-task sweep was not scheduled by production Worker | invoke existing DB02 repository sweep independently after scheduler tick, preserving DB00 behavior |
| P1 | Detached Chat banner asked users whether to continue, and could grant local tools indiscriminately | remove global banner; already-running Web/BYOK model requests can continue when switching rooms in the same document; local tools stop at checkpoint until original room is foreground; cancellation belongs to original run |
| P1 | Reconnect interpreted a raw Response as JSON and stopped on first terminal page | validate identity, sequence and complete terminal cursor; persist each page and cursor together, no duplicate model execution; retain original room |
| P2 | Chat service flagged completed runs as active | distinguish active state and incomplete remote replay |

## PRD50 disposition

“Existing/partial” means code was inspected but full PRD acceptance has not been demonstrated. “Repair” refers to this branch, not production. Neither mocked model responses nor local PostgreSQL-compatible WASM exercise a real paid provider.

| PRD | Disposition / evidence |
|---|---|
| 01 | Baseline #134 → #135–137 → this branch pinned; source audit |
| 02 | Existing regression suite; production #137 inline repair; additional targeted tests |
| 03 | Partial: no fresh production CPU / Neon / cost baseline |
| 04 | Existing trace/event contract; task-specific acknowledgement and errors |
| 05 | Repair: precise fence, unknown, capability, quota, storage errors |
| 06 | Partial: existing safe structured observations; no new sampling benchmark |
| 07 | Existing module boundaries preserved; Chat/AI only |
| 08 | Existing Chat Linker; no duplicated transport architecture |
| 09 | Repair: authoritative transitions, fences and terminal tails |
| 10 | Repair: shared JSON and SSE parsing, bounded cursor replay |
| 11 | Existing Chat storage port; correct active task projection |
| 12 | Existing mAPI registry; real ordinary-UI remote admission remains missing |
| 13 | Repair: scope, explicit BYOK consent, session validity, no credential projection |
| 14 | Partial: bridge contracts exist; not all mAPIs exercised through real UI |
| 15 | Existing repository port; DB02 runtime path does not fall back to DB00 |
| 16 | Extend existing gateway with atomic finish-events RPC |
| 17 | Repair: bounded text snapshot, encrypted key ref, no opaque attachments/tools |
| 18 | New append-only DB02 migration v15; quota/terminal atomicity |
| 19 | Partial: DB00 authentication and audit remain existing dependencies; no isolation drill |
| 20 | Existing Responses Provider adapter reused |
| 21 | Partial: provider capability and API compatibility not fully live-tested |
| 22 | Repair: inline continuation preserved; background text-only snapshot validated |
| 23 | Repair: durable mark before generation, incomplete terminal treated as unknown |
| 24 | Repair: exact input + output quota; actual usage and Profile limits |
| 25 | Repair: pre-dispatch rejection for submitted/unknown, acknowledgement validation |
| 26 | Existing provider registration |
| 27 | Existing DB02 metrics and #136 retention; no new cross-isolate live measurements |
| 28 | Existing registry and management page; no replacement UI |
| 29 | Existing parameter types and bounds |
| 30 | Repair: actual Chat route reads shared catalog and runtime snapshot uses batching |
| 31 | Existing six language/palette; no added banner text; Chromium required |
| 32 | Partial: durable server path exists; ordinary browser Chat still uses inline linker |
| 33 | Partial: Cloudflare DO candidate configured in #135; GCP entrypoint has no deployed DB02 runner, reports unavailable rather than false health |
| 34 | Repair: explicit consent, encrypted actor/task credential, session revalidation |
| 35 | Repair: fencing, longer lease, stale writer rejection, concurrency bounds |
| 36 | Repair: checkpoint CAS, expired unknown sweep; no blind paid replay |
| 37 | Partial: text-only server API independently runnable in fixtures; ordinary Chat is not wired to submit it. Same-document navigation continues without prompt; browser close is not yet fully supported for ordinary Chat |
| 38 | Repair: prompt removed, local tool wait/cancel retained; server pause/inject intentionally unsupported |
| 39 | Partial: no paid replay; cross-isolate durable failover policy and independent deployed GCP still pending |
| 40 | Repair: complete paged replay and commit cursor with room transcript |
| 41 | Repair: task identity and original room state |
| 42 | Existing theme/locale behavior preserved; real-device regression not executed |
| 43 | Repair: remove banner, stop subscriber only, prevent room contamination |
| 44 | Targeted regression tests; full CI and real-device acceptance pending |
| 45 | Bounded page reads; not a full performance benchmark |
| 46 | Repair: DB02 round limits + checked quota; global fairness under real concurrent traffic unverified |
| 47 | Batched events, atomic final tail; actual Neon/Cloudflare cost not measured |
| 48 | Fixtures cover duplicate submission, cancel, terminal and replay; PG16 CI and real provider failure matrix pending |
| 49 | No invented metrics; live production observations still required |
| 50 | PR, CI, migration, deployment and end-to-end validation are distinct checkpoints |

## Deployment

- DB00, DB01 and DB03 are unchanged. DB02 moves from v14 to v15. Do not edit old migrations or run arbitrary SQL against another node.
- Use the existing owner-only `backend/scripts/database-plugin-migrate.mjs` with the pinned DB02 identity, existing runtime role and checksum ledger. The migration also grants only the new explicit function to the restricted role.
- Coordinate DB02 schema and Worker release: runtime identity validation is exact. Stop admission or use a maintenance window during migration; do not run mismatched Worker/schema versions. Confirm the prior Worker has no pending paid requests before cutover.
- Verify main CI, live two-round and multi-round response, pure-text remote API task, cancellation and reconnect, actor quota, provider metric permit, DB02 identity, Pages assets and Worker health. No production migration or deployment is implied by this PR.
- Browser-independent ordinary BYOK Chat needs an actual admission route with user-approved credential persistence and explicit capability selection; do not silently disable tools or transmit keys. The Google standalone entrypoint lacks a production dispatcher, so it is not a verified fallback. Do not enable it until its real service is implemented and exercised.
