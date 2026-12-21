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

## Increment 2
- Profile preferences for L0–L7/INF are defined centrally; the read-only runtime captures the selected level and effective factor limits. INF remains a preference, bounded by existing session storage (16 tasks/agents), four concurrent requests, and the 100,000 token admission ceiling. Per-provider/account quota is still enforced by Chat. Owner-local Factor overrides are not yet integrated into the authenticated server profile.
- `wps collab runtime create --prompt "task" --budget 2000 --profile L2`; `wps collab runtime run --tree-id <id> --drain yes` advances up to three waves of fenced tasks in one explicit request. Legacy run still advances one wave. Unknown usage stops draining; no automatic reissue of reserved tokens.
- Internal staging service binds an attempt to the existing tree CAS, verifies actor/tree/agent/generation/task/fence, requires injected current mount-policy and native-observation ports, pins immutable content snapshots, supports staged CRUD and guarded streaming reads, and derives submission lineage in the ledger from the successful attempt's persisted metadata. This is not enabled by any public endpoint. Staging cannot change native files.
- Tests cover profile bounds, L0, autonomous bounded text scheduling, staged create/update/delete/read, replay and stale/revoked authority. No production SQL, device bridge, external MCP activation or autonomous native merge is claimed. Before public activation, the mount-policy port, resource lease, durable context, cross-domain settlement/merge, pin lifecycle and real browser/MCP integration still need end-to-end verification.

## Increment 3
- Registered Artifact consent commands now use the same explicit leaf AUTO migration as WPS. Old implicit AUTO or a parent AUTO does not enable page-image disclosure. The UI shows a six-language warning before saving PDF page-review AUTO. Chat-only, live session, same task/revision, image limits and DENY checks still apply; explicit AUTO is audited. QUERY remains one-time approval. This supersedes Increment 1's temporary Artifact exception.
- The server-only remote task-cancel control has a distinct authenticated queue lifecycle; it is not yet integrated into the browser command policy tree.

## Increment 4
- An explicitly saved owner-local Factor configuration is now sent on runtime creation as a constrained preference. The API validates the complete factor schema, intersects it with the chosen profile and server caps, and freezes effective limits for the tree. Unedited defaults use the selected profile. The runtime request also receives the configured command execution timeout as an abort signal instead of waiting indefinitely after expiry.
- This does not make device-local settings a server-wide synchronized authority; a later account-level configuration store remains necessary.

## Increment 5
- Internal task-scoped CLI gateway binds identity and signal from the trusted runtime. It lists implemented commands and routes Direct inspect/read/create/write/delete and Stream range read to the attempt's staged workspace, requiring separately injected live command policy and mount authorization. CREATE requires WX, DELETE D, UPDATE W; reads require R. Write/delete require an explicit version hash, and large reads return bounded ranges. Unimplemented commands fail closed. No native file mutation, external publication or public model tool registration is enabled.

## Increment 6
- Internal scheduler commits bounded agent context and delegated child prompt together with task completion and token reservations in one tree CAS. The old context port is read-only initial seed; no pre-CAS context write remains.
- Successful staged child work automatically derives a transaction ID from tree/task/fence and prepares + settles it to the verified parent in one ledger CAS. Unknown settlement returns PENDING, and the deterministic operation can be reconciled without rerunning the model. Existing aggregation consumes verified settlement inputs. Cross-domain revocation races and a durable background retry loop still require production integration.
- The internal merge executor also accepts CREATE (absent baseline) and DELETE (null final hash), only with explicit operation-specific verification and a staged-delete port. UPDATE replay fingerprint remains compatible. Every publish still requires independent native writer and resource fencing; unknown publication is quarantined. This is per-file, not an atomic multi-file deployment or a publicly reachable native writer.

## Increment 7
- Existing MCP WPS queue can now relay authenticated **read-only** Collab runtime status/create/inspect/run/stop commands through the browser's same DENY/QUERY/explicit AUTO policy. The server verifies the live claimed OAuth task, actor and decrypted exact original command/parameters. Remote-created tree ID is the task ID (idempotent creation); all subsequent remote operations are restricted to the originating OAuth session and revalidated during scheduling. Browser logout/revocation/remote expiry deny further state commits. No mounted/Artifact tool capability transfers to that runtime.
- Full external transactional MCP (native browser authorization, staged file stream/write/task-scoped gateway activation, settlement and recoverable publication) is still not public. The internal gateway remains disabled until these ports and integration are verified.

- Remote state read and CAS now conditionally execute in the same PostgreSQL statement as a live claimed-task check holding row SHARE locks. The remote OAuth session must be bound to the current authenticated browser session digest (adopted sessions require reauthorization for Collab). A separate test exercises the real worker role against the existing agent/session migrations; no new SQL migration or raw runtime-table grant is required.

## Increment 8 — authenticated MCP native transactions
- The original owner-only `wps collab merge` remains unchanged in authority. New MCP-specific `wps collab remote-merge` leaves require a verified claimed task (live OAuth session, task, timeout), have separate affirmative QUERY/explicit leaf AUTO policy, and use an encrypted Stream scope bound to actor, OAuth session, mounted resource, mount revision and path. Existing owner AUTO never silently enables a remote command. Parent DENY, direct/stream dependencies, RWXD and browser permissions still gate every operation.
- Native staged UPDATE supports prepare/open/write/status/checkpoint/pause/resume/commit/reconcile/cancel/close and version-checked text merge; binary updates support chunked streaming.
- `wps collab remote-create open --resource <mount> --path <file> --size <bytes> --sha256 <hash>` records observed absence. Use write chunks, then commit with session, expected SHA and idempotency key. `wps collab remote-delete open --resource <mount> --path <file> --if-version <hash>` records the current version; commit with session, original SHA and idempotency key. Both keep original state until commit, persist COMMITTING before publication and require explicit native rights and session checks. Reconcile detects an observed desired target; uncertain operations are never blindly replayed.
- Mount aliases `md` and `pdf` are accepted for authenticated, claimed MCP commands, sharing backing Direct WPS policy. Command list advertises scope, separate policy and mounted alias support. Room Artifact commands remain separate.
- This is a browser-device single-file transaction path. File System Access cannot ensure atomic multi-file publication or exclusion of independent external filesystem writers. A failed create may leave an empty native file; the retained evidence requires reconciliation. The API runtime's autonomous model children are still text-only; these native MCP commands are not yet automatically delegated to those children.

## Increment 9 — MCP room-scoped Artifact
- `wps collab remote-artifact room` discovers the selected room; `wps collab remote-artifact run --room <id> --command 'artifact md create --name example.md'` routes the MD/PDF registered room command through the live browser. For content commands supply `--content-base64 <UTF-8 base64>` together with the inner `--content-ref content_inline`.
- Gateway leaves default to QUERY; explicit leaf AUTO remains subject to the underlying artifact policy. A short-lived host lease binds task, OAuth session, room and inner command ID; a heartbeat invalidates it on remote expiry. No room access outside the current browser room. Draft mutations require the originating OAuth session; export freezes further MCP edits. The user can still manually edit an attachment. Account-level template/reference operations and chat-only PDF page review are excluded.
- Command discovery reports the supported room commands and invocation route. Per-file and per-room operations remain browser-bound; this is not a general cross-room attachment API, remote shell or autonomous runtime model-tool delegation.
- Tests cover the claimed gateway, malformed scope/unsupported operations, revoked session, explicit policy, draft ownership and publishing. Chromium OPFS tests extend native staged create/delete across reload and different OAuth sessions.

## Increment 10 — durable parent continuation
- Main after PR #74: 996ca282771ad42a7f8a3b62d6f5257ca0868765.
- The authenticated read-only provider can now opt into `waitForChildren:true`. Child creation, usage charging, reservation and parent WAITING are one fenced state CAS. WAITING releases its scheduler slot. A fresh claim resumes the parent on a separate metered model round, passing bounded excerpts of its own direct child results and status, including explicit failed children.
- Only explicitly registered direct-child waits can treat failure/cancellation as terminal; ordinary DAG dependencies still require success. Child budget reservations retain at least 256 tokens for a requested continuation, and model-driven wait/creation is bounded to four attempts. Existing one-shot delegation remains backward compatible.
- No tool or mounted-file authority was added to the provider. Live delegated file tooling, account-wide factors, multi-file publication, and complete MCP coverage remain open. Unknown model outcomes remain fenced instead of speculatively refunded.

## Increment 11 — internal settlement recovery and merge observation
- Trusted runtime `reconcileCompleted({after,limit})` scans bounded completed workspace records and calls the existing deterministic settlement hook against their original fence/generation. A reconstructed runtime can retry pending settlements without model execution or duplicate ledger entries. Terminated agents, stale generations and expired trees fail closed. This is an internal reconciliation port, not yet a durable background worker or public MCP command.
- Native merge `inspect(intent)` checks the actor-scoped journal's exact intent fingerprint, current writer authority and observed version. It reports target/baseline/diverged without mutating the journal or issuing another native write. Matching bytes alone cannot establish causation. UNKNOWN_OUTCOME remains quarantined until an independently verified recovery decision.

## Increment 12 — separated MCP PDF catalogues
- `wps collab remote-artifact reference --room <id> --command 'artifact pdf reference list'` and `... reference ... 'artifact pdf reference use --reference-id <id>'` expose the static reference catalogue. The distinct `template-read` leaf permits list/inspect/read-file/use/analyze of account-local IndexedDB templates, under an independent consent rule and underlying Artifact rule. Command discovery advertises both paths and account scope.
- The selected room, OAuth claim and exact command/catalogue scope must match the live browser lease. Mounted template content is deliberately blocked until a native MCP-scoped mount read port is added; no template mutation or browser file picker authority is delegated. PDF page vision remains chat-only.
