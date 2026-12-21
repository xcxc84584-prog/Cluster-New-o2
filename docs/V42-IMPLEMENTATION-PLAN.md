# V42 implementation checkpoints

Base: main 998c2636619d7ae993c6ccda4af1350a01ec3514 (PR #73). Keep V42.

## Targets
1. Transactional Collab CRUD (not direct mounted writes).
2. Autonomous API subagent spawn and scheduling.
3. Full scoped external MCP Collab.
4. Single Collab (c) node (user reported complete; regression only).
5. Scoped subagent mounted CRUD.
6. Autonomous submission, clearing, settlement and merge.
7. Complete authorized CLI discovery and invocation for subagents.
8. Authoritative Factor x AI Profile, L0-L7/INF (unlimited preference cannot override provider/system/account/safety limits).
9. DENY / QUERY / AUTO for every command; no automatic elevation of existing permissions.
10. Markdown Viewer inline Mermaid, movable zoom anchor, viewport scaling (existing V42 code/tests observed; verify CI).
11. Chat attachment rename (user reported complete; regression only).
12. Collapsing the global toolbar closes Explorer and its resize divider; expanding the toolbar leaves Explorer closed. Preserve width preferences; test mobile, desktop, and reload.

## Increment 1
- Target 12: reuse the workspace sidebar's existing close path to release pointer capture and update visibility, layout and accessibility.
- Target 9, WPS portion: explicit leaf AUTO for WPS commands requiring consent. Existing implicit/legacy AUTO settings continue to resolve to QUERY until the owner explicitly sets the leaf. Parent DENY, cascade revocation, owner-only restrictions, mounted RWXD, browser permission and stream/version checks remain in force.
- Artifact page-image release retains its distinct mandatory one-time consent until the separate policy and data-disclosure path are migrated and tested. Global target 9 is not yet complete.
- Existing native merge already supports content-level disjoint edits and owner-local writes; the internal backend hash-only threeWay helper is not the only merge implementation.

## Remaining dependency order
CP01 registry/rename regressions; CP02 profile-factor authority; CP03 transactional API runtime with durable fenced context; CP04 common CLI authorization; CP05 shared authority/lease/resource locks; CP06 workspace CRUD metadata + manifest/stream; CP07 settlement and recoverable multi-file merge; CP08 authenticated MCP/device execution; CP09 events, UI, live 500 MiB and all regressions. Never enable a write path through a flag alone. No production migration or merge in this increment.

Do not count unverified checkpoints as complete. Local targeted tests are not evidence of deployed PostgreSQL/browser/MCP behavior.

## CRUD staging foundation
`modules/collab/workspace-index.mjs` implements pure revisioned metadata transitions with immutable original observation, CREATE/UPDATE/DELETE, working-version inspection, list, tombstones, idempotent operation IDs and existing Clearing lineage. This is not a public CRUD API or a live writer. A later CP06 integration must bind verified actor/tree/agent and mount identity, pin snapshots, persist CAS with the authority, enforce current permissions on every operation, and route to the existing ledger and writer. No production SQL migration in this increment.
