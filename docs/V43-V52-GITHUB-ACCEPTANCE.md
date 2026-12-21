# Collab V43–V52 internal implementation and acceptance

Scope: GitHub-only development branch, stacked on V42. No Staging, Neon, Worker,
Pages, public MCP commands, production writer or runtime activation.

## Changes and limitations by checkpoint

| Checkpoint | Implemented and testable | Remaining acceptance |
|---|---|---|
| CP02 | Session isolation and account-wide mount writer exclusion; internal runtime has agent-scoped context and token accounting | Live Chat integration, complete tool and result accounting, control channel, all identity propagation |
| CP03 | CAS-backed resource coordinator, hierarchy conflicts, non-expanding permission overlay, writer fence verification at internal host | Trusted physical mount resolver, actual Direct/Stream/Artifact integration, V41 authority unification, cross-device tests |
| CP04 | Persistent runtime transitions, bounded model port, agent-specific contexts, model-proposed child creation with checked capability and token reservations | Actual model provider/Chat adapter, user-approved delegation, fenced context storage, message bus, task input/result persistence |
| CP05 | Concurrent CAS claims, task and agent limits, existing DAG and wait/release transitions, failed dependencies cancelled | Real provider overlap, resource-aware scheduling and fair scheduling under load |
| CP06 | Heartbeat, stale-fence rejection, cancellation signal, explicit unused-budget reconciliation before recovery, durable metadata | Crash-safe provider usage reconciliation, independent production recovery channel, life checks, durable context checkpoint |
| CP07 | Immutable content manifests, 1 MiB slices, deduplication, per-tenant PostgreSQL content, references, bounded garbage collection | Actual WPS Stream workspace integration, workspace authorization, real browser 500 MiB benchmark |
| CP08 | Tenant-scoped CAS transaction ledger, task/fence/generation and ownership validation, idempotent ledger transition | Unified authority, durable submission certificates, cryptographically bound snapshot ownership and lineage |
| CP09 | Existing causal clearing and immutable operation lineage, parent validation, atomic CAS aggregation | MOVE semantics and multi-layer certificate issuance, authority integration |
| CP10 | Hash-based three-way decision, staged streaming, pre/post version checks, persistent merge journal, unknown outcome blocks replays | Trusted native writer, durable V41 certificates, text merge/rebase, DELETE/MOVE, multi-file compensation and release on reconciliation |
| CP11 | Existing viewer/CLI/Chat and browser regression suite retained | Structured multi-agent Chat activity, full CLI integration, verification of responsive dimensions, task manifest inventory |
| CP12 | GitHub regression suite plus new runtime/resource/storage/merge tests | Full PRD task-by-task evidence, real multi-agent and cross-device load, production configuration, rollback drill and runtime activation |

The new SQL is intentionally owner-only in a separate internal schema. It does
not replace or extend the live V41 authority without an explicit integration.
The internal host is a composition point, not a production entry point. Runtime
state and ledger metadata are durable; model prompts and results remain under
the trusted context port. A model port is exercised with controlled test inputs,
not a real provider key. An unknown model outcome remains reserved until a
trusted reconciliation establishes whether the reservation can be reused.

The 500 MiB test is an algorithmic generated stream with repeated content; it
checks chunk sizing, hash integrity and deduplication. It is not a browser
filesystem or network throughput benchmark.

Run locally with Node 22:
```sh
node --test backend/test/collab-internal-runtime.test.mjs
```
In GitHub Actions, O2_TEST_PG_URL enables the PostgreSQL tests with two independent
connections. Existing checks.yml also runs full verify and Chromium regression.
Migration 016 precedes 017; neither is applied to a production database here.
