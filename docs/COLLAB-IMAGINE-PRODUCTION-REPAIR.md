# Collab × Imagine production repair

Base: 7aeb475 (same source tree as PR #118 merge). This is an implementation
increment, not certification of all 18 production PRDs.

## Evidence and checkpoints

The reported test had a room at INF, a collaboration tree at L3, three first
round COLLAB_BUDGET_EXCEEDED failures, await IO_ERROR and later cancellation
requiring reconciliation. An Imagine response failed validation while a second
returned success. The log did not prove child-generated images.

- PRD01: authenticated room UI forwards its task snapshot profile; narrower
  explicit requests accepted, escalation rejected in trusted host. Direct
  owner/MCP behavior preserved; server still validates selected profile.
- PRD02–03: exact token count retained, preflight rejection returns measured
  remaining/input/min-output information, PREPARED and SUBMITTED persist
  separately. Only server-confirmed PREPARED rejection clears pending. A
  submitted ambiguous outcome still fails closed. Tests exercise three agents
  simultaneously, zero generation submissions, correct terminal FAILED.
- PRD04: server receipt is idempotent within a lease and the request-local
  settlement promise cannot falsely return success after a failed split
  settlement. Cross-isolate Chat/Collab durable ledger reconciliation remains
  incomplete; existing DB020 is unchanged, no recovery guessing or auto replay.
- PRD05–07: collect/run report actual executionStatus and counts; claimed
  tasks begin execution immediately; runner observes all results even when a
  later claim fails. Safe known preflight failures finish normally. Unknown
  active writers remain fenced; complete expiry/manual reconciliation remains.
- PRD08: existing spawn/dispatch CAS and scope maintained. Distributed create
  idempotency and operation status lookup remain open.
- PRD09–10: delegated Plugin/Artifact commands checked against capability;
  scoped images routed via existing Collab API with task, room, live fence and
  write capability. Per-task image count and exact reported image tokens are
  stored separately from text total; no estimated cost or cross-tenant key.
  Gateway rechecks lease before provider and before publishing. Scope checking
  and receipt recovery across every other Plugin still needs further testing.
- PRD11–12: typed image diagnostic reasons for invalid bytes/format/hash/count/
  size, JSON and body interruption; submitted invalid responses suppress
  further automatic generation within the same chat tool task. Scoped image
  reservations prevent duplicate operation and another image generation over
  an unresolved submission. Durable Binary re-publication after failed local
  publish and cross-isolate owner image receipts are not yet implemented.
- PRD13–14: optional root/query/limit/offset on existing command list. The Chat
  path uses a compact discovery index when no filters, full details on filtered
  requests; human/MCP full list, export and registry unchanged. No claim of a
  measured production Token savings. Further model context/reference work open.
- PRD15–16: Plugin events include real task/agent/tree and chain metadata; image
  publication event records actual references; command source corrected for
  ordinary Chat. READ_ONLY/server merge remains a separate safety capability.
  Full production distributed trace acceptance remains open.
- PRD17: remove unused full Agent event array, retain bounded images, parallel
  lease policy and paged command results. Full CPU/Neon/Provider benchmark open.
- PRD18: controlled two-subagent image fixture verifies real browser executor,
  Worker route, provider-shaped response, separate receipts, publication and
  denied read-only agent. No paid provider call or physical device claims.

No new SQL migration or production setting changes. PR should not be merged
without required CI and user authorization. Real production DB020 readiness,
provider response and physical devices must still be independently validated.
