# MindMap V1 implementation notes
Baseline 960e829 (main). Existing client is native DOM/ES modules, not a framework application.
Reviewed Note V3 project/search storage, Chat actor encrypted storage/history/room lease, image/document attachment cards/viewers, workspace toolbar and Back history, CommandCore parser/policy/Gateway, permission registry RWXD and mounted permission editor.
 
## Reference review
- [xyflow](https://github.com/xyflow/xyflow) MIT: separate nodes/edges and viewport transform with batch node changes.
- [tldraw](https://github.com/tldraw/tldraw) tldraw SDK license (production key required): viewport culling and separate persistent document/session state; do not import SDK.
- [Excalidraw](https://github.com/excalidraw/excalidraw) MIT: selection sets and group translation.
- [Mind Elixir](https://github.com/SSShooter/mind-elixir-core) MIT: framework-agnostic metadata/relationships and touch interactions.
- [ELK.js](https://github.com/kieler/elkjs) EPL-2.0 OR GPL-3.0-or-later (package.json): graph layout separate from rendering; worker for expensive layout. Layout engine is not needed for initial manually positioned nodes.
No third-party code copied or packages added. Use native Pointer Events, a bounded fixed-grid spatial index, indexed graph edges, local transaction revision CAS and metadata-only queries. Existing account boundaries remain mandatory. Never grant Agent access merely because a note is open.

## Architecture and safety
- Note IndexedDB upgrades to v6 (v4/v5 stores preserved; encrypted map-file-data added): map-nodes (actor/note/node primary key, compound spatial tile index), map-edges (outgoing key and incoming index), map-revisions (document revision and exact count). Existing Note projects/search/index metadata stay intact. Deleting a note atomically creates a recycle record and tombstone while preserving graph metadata for restoration. Permanent note-recycle removal deletes graph metadata, not underlying Chat data. Each graph transaction checks a live note and actor; mutation requires exact revision and commits at most 100 operations atomically. New uploads are stored atomically with the owned node; soft deletion preserves the encrypted bytes, permanent recycle purge deletes only the node-owned file chunks. Legacy Chat references never delete original Chat file bodies.
- Chat nodes receive system UUIDs. Existing encrypted Chat storage records immutable `_mindMap` scope (note/node), employs the same room lease, messages, viewers, composer, preferences and tools, and excludes scoped rooms from ordinary history and the ordinary active-room pointer. Chat title is authoritative after creation; graph metadata is mirrored and visible title lookup is bounded. UI and native browser Back use nested same-document entries. The user's normal chat and draft are retained.
- Note canvas: metadata only, fixed 256px grid, 240 visible/overscan result budget, 64 incident edges/node, 480-title LRU. When a viewport is too dense the UI says to zoom/pan; it does not claim all overlapping nodes are drawn. Layout, position, selected IDs and nested chat route are tab-local. Graph changes broadcast only a revision, not content. Full-document layout and offline cross-device synchronization are not part of V1.
- Canvas occupies the whole available workspace below the shared toolbar. The note title uses the centered, ellipsized toolbar field; the toolbar right-side icon opens the compact content-sized management drawer. Unselected actions (chat, upload attachment, multi-select, reset to 100%) live in the drawer; pan, wheel/pinch zoom and node/group drag remain direct canvas interactions. A selected node's rename opens a guarded modal, retains unsaved input on error, and checks the graph revision before mutation. No redundant map toolbar or direction/zoom +/- buttons.
- The Note owner UI uses the existing RWXD editor/registry, not a new permission table. Per-note roots are `mindmap:<note-id>`; the note-owned chat child inherits the root restrictions. Independent uploads inherit their note root RWXD policy directly; no per-file configuration or extra query. Legacy external Chat references retain their existing exact source-resource policy. Note grants never imply permission for other mounts/files.
- Gateway: existing registered parser + command policy + claimed MCP task/session verification + per-note RWXD authorization. QUERY prompts use existing authorization UI; AUTO must not skip resource checks. Mutations to permissions are owner-local only and require confirmation. Legacy external Artifact discovery is denied while a note-owned room is active; external agents must use the scoped MindMap reader. Internal Chat Artifact tools continue through their existing room-local policy. No SQL or new Agent tool entry. Both Chat and MCP use existing `wps` tool with registered MindMap command strings.

## CLI (V1)
The root is `MindMap` (case-insensitive root). Arguments use the existing quoted CLI token parser, not a Shell. Results use CommandCore's normal `{id,status,result,timing}` or `{id,status:"ERROR",error,timing}`. Never treat a returned command ID as an authorization token. All operations on a note use its actual ID returned by list or the owner UI.
 
| Command | Required / optional flags | Result |
|---|---|---|
| MindMap list | cursor, limit (1–20) | accessible note metadata, opaque continuation; QUERY notes require a targeted approval |
| MindMap info | note | note ID, name, graph revision, node count |
| MindMap node create | note, if-version, data JSON | created node ID(s), revision/count; chat UUID allocated internally |
| MindMap node read | note, id | one node and revision/count |
| MindMap node update | note, id, if-version, name | updated node, revision/count |
| MindMap node move | note, id, if-version, x, y | revision/count, changed IDs |
| MindMap node delete | note, id, if-version | remove graph reference and incident edges |
| MindMap node batch | note, if-version, data JSON array | up to 100 creates/moves/deletes/connects/disconnects; one graph transaction; rename is a single operation because Chat and graph use separate databases |
| MindMap tree read | note; cursor, limit (1–50) | bounded node metadata page; next node-ID cursor |
| MindMap tree query | note, id; cursor, limit, direction (in/out) | bounded adjacency page |
| MindMap chat read | note, id; cursor, limit OR seq, offset, length | up to 12 transcript summaries; long messages have truncated flag and exact sequence for separately paginated text |
| MindMap attachment list | note; cursor, limit | attachment nodes in the bounded page of graph metadata |
| MindMap attachment read | note, id; file (group member ID), offset, length (1–65536) | exact owned file (or legacy reference) bytes in base64, next byte offset, requires note R (legacy external reference also requires source R) |
| MindMap permission get | note; id | existing encoded RWXD mask (owner can inspect configuration; Agent must pass R checks) |
| MindMap permission set | note, policy, confirm=yes; id | owner-local only; existing registry mask, optional exact legacy / Chat node resource; owned uploads use note root only |
| MindMap permission unify | policy, count, confirm=yes | owner-local only; atomic registry batch over live note roots, count/revision verified |

`--policy` is the existing two hex digits (QUERY mask then AUTO mask, RWXD bits 8/4/2/1, no overlapping bit). Example `08` grants automatic R only; `00` denies all. Mutations require the exact revision from info/read. Example:
 
```text
MindMap info --note NOTE_ID
MindMap node create --note NOTE_ID --if-version 0 --data '{"type":"chat","name":"Research","x":120,"y":80}'
MindMap node batch --note NOTE_ID --if-version 1 --data '[{"op":"move","id":"NODE_ID","x":240,"y":80}]'
MindMap tree query --note NOTE_ID --id NODE_ID --direction out
```

New attachment nodes must originate from the owner’s native upload chooser (20 MiB per file, same existing Chat policy). CLI attachment creation returns ATTACHMENT_UPLOAD_REQUIRED rather than accepting a Chat reference or arbitrary paths/bytes. AES-GCM uses the existing actor key with note/node/version/chunk associated data; metadata and ciphertext commit together. Viewers and native export read only on use. Markdown source edits atomically replace the owned file version; no Chat message/room is created. Legacy references are not migrated. A graph-created room whose local initialization is interrupted is listed in `pendingRooms`; opening it retries initialization with the same UUID.

Error codes include INVALID_ARGUMENT, INVALID_NOTE, NOTE_NOT_FOUND, NODE_NOT_FOUND, NODE_EXISTS, INVALID_NODE_TYPE, INVALID_ATTACHMENT_REFERENCE, INVALID_COORDINATE, INVALID_RANGE, EDGE_LIMIT, BATCH_LIMIT, VERSION_CONFLICT, CHAT_SCOPE_MISMATCH, CHAT_ROOM_BUSY, CHAT_ATTACHMENT_MISSING, RWXD_DENIED, MINDMAP_OWNER_ONLY, MINDMAP_SESSION_REQUIRED, COMMAND_DENIED, POLICY_CHANGED, TIMEOUT, CANCELLED, SESSION_CLOSED and MINDMAP_UNAVAILABLE. In a no-browser situation the existing MCP task queue/expiry applies. Retry uncertain mutations by first reading the committed graph revision, never blind-replay.

## V1 boundaries
- Removing a graph chat node or note preserves its encrypted chat room. Owner-only recycle and diagnostics now restore note/node metadata and eligible edges; orphan-room recovery restores the original Chat UUID/scope. Permanent deletion is explicit, separate, reference-checked and lease-checked. Attachment node deletion never deletes the original; broken references are recoverable metadata, not automatically removed.
- Separate databases mean Chat title and graph metadata are not a single distributed transaction. The Chat title is authoritative; conflicts are surfaced, not overwritten. Batch rename across materialized chats is not exposed.
- Node metadata uses existing local Note account isolation; encrypted chat messages, file bodies and secrets remain solely in Chat storage. No cross-device synchronization.
- IndexedDB, Chrome viewport and simulated pointer/touch tests exercise browser paths. Real mobile device memory pressure, native hardware Back, real model-provider and externally authenticated MCP end-to-end testing are not covered by the fixture. No production deployment in this PR.

## Local Chromium measurements (controlled synthetic grid fixture)

| Nodes | Seed inserts | Indexed viewport read | Visible metadata | Actual UI first paint wait | Rendered node elements | Zoom input to transform | Drag input delivery | Browser-reported JS heap |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
|100|22ms|4ms|4|84ms|4|67ms|78ms|29.4 MB|
|1,000|230ms|6ms|12|89ms|4|53ms|81ms|29.4 MB|
|10,000|2,972ms|8ms|12|89ms|4|53ms|83ms|29.4 MB|

Measured in one local headless Chromium run (the viewport and UI dimensions differ). The heap value is browser-reported coarse JS heap usage, not peak memory, process RSS, or verified physical-phone performance. Drag input time measures delivery of the synthetic pointer sequence rather than FPS; batch position commits and cross-tab state were verified separately. The model-response test is a controlled SSE fixture, not a real provider invocation.


## Recycle and integrity diagnostics (v5)
- Note trash: stores the original project row in a separate actor-keyed table, leaves a minimal tombstone in the active project table, and preserves graph metadata. Restore re-creates searchable project postings and advances the account revision. Explicit permanent metadata removal leaves the tombstone and deletes graph/recycle/edge metadata in a single IndexedDB transaction.
- Node trash: stores the original node record including stable Chat UUID or exact external attachment ref; outgoing/incoming edges move to an archived edge store. Restoring both endpoints restores eligible edges; absent endpoints and degree-conflicts are retained, reported as pending, and never create invalid links. Permanent node purge removes archived incident edges and its own uploaded file ciphertext atomically, never a Chat source file.
- Diagnostic pages use bounded cursors: orphan Chats, orphan nodes lacking a valid project/backup, broken Chat or attachment references, dangling live edges. Chat scan uses at most 20 actor room headers per page, skipping indexed ordinary rooms; never returns messages, credentials, draft text or file bodies in diagnostics. No auto-removal of broken data.
- Recover orphan Chat into original note/node scope with the same UUID; if the original project was removed in legacy storage, explicitly restore/recreate that identity, never overwrite a live note. Recycled nodes/projects protect Chat references while recoverable. Permanent orphan Chat deletion is a separate owner UI confirmation; requires zero indexed live/recycled Chat or attachment references and the exact encrypted room version/scope under the existing room lease. Any active/unresolved saved Agent checkpoint or busy room prevents the operation; confirmed deletion preserves global usage records through existing Chat remove. Browser focus/other-tab state is not a substitute for the actual room lock.
- Recovery mutations use the same actor graph lock, IndexedDB transaction revision checks and broadcast invalidation. Owner UI only; no new Agent command or automatic destructive cleanup. Broken source content cannot be magically restored; only its reference can be retained in recycle. No cross-device sync or new server data.
- Regression suite `tests/mindmap_recycle_ui.py`: actual UI note and node restore; existing Chat UUID/draft retention, deferred edge restoration, active/recycled external references blocking purge, concurrent Chat room lock, stale version, unfinished checkpoint, original note recovery, dangling edge repair, broken reference recycling, actor isolation, and verified encrypted room removal with a controlled fixture. CI pinch regression: view remains pinch-capable during an in-flight node write; test waits on explicit graph mutation busy state and sends progressive actual CDP touch events.

### Attachment groups and canvas presentation
- Native multi-file selection creates one independent node, with stable per-member IDs, metadata and separate actor/note/node/member/version/chunk authenticated ciphertext. Limits follow MainCore (20 MiB/file, 32 MiB/group, 64 members). V6 single-file nodes remain compatible without migrating their bytes. Node rename changes group title, not member filenames. Recycle is atomic for all members; permanent purge is scoped to the node.
- Reuse Chat's collection icon, metadata, dialog, viewers, and flat native ZIP writer. Group title is node name; opening a member decrypts only requested content; Markdown edits update only that member. CLI node/attachment list returns member IDs; read requires --file for groups in addition to note RWXD checks.
- Grid toggle is tab/note-local; drawer opens with reduced-motion-aware sliding, Explorer-style row dividers, and dismisses on an outside tap (not a drag/pinch). First canvas paint waits for styles and viewport metadata under the existing global logo/progress loader.

### Note-owned permissions and interaction refinement
- Uploaded single files and groups use the note root policy; a stale independent upload mask is ignored. `permission get --id` returns the inherited policy, and `permission set --id` on an owned upload is rejected rather than silently changing permissions for the whole note. Legacy external references still require the source policy.
- Dragging updates existing SVG path endpoints from transient node positions, without extra graph writes. Cancellation or pinch restores committed positions. The selected card uses a dark, contrast-safe palette fill and thicker border.
- Reused Chat viewers run in a transparent modal-only frame above the still-mounted note canvas. The underlying Chat composer and transcript remain hidden and their runtime is not made visible. Native Back, closing nested viewers and late cancelled reads do not navigate to the ordinary Chat page.

- Desktop and touch use the same pointer gesture contract: short press opens, long press selects using MainCore hold/movement thresholds, desktop right click selects and opens the manager. Multi-select short presses toggle membership; outside clicks do not close the manager or clear the selection until explicitly cancelled. Drag/pinch/cancel do not trigger opening. Selected cards use a moderate palette-derived fill and a thicker border rather than inverted text. Attachment overlay aligns its iframe color scheme with the parent, preserving the note canvas behind the collection.

- Recycle/diagnostic browser: category dropdown and keyword search, fixed-height scroll region with stable cursor pages (six metadata records per request), and stale-query cancellation. Empty diagnostic pages are skipped incrementally; search does not fetch complete chat histories or attachment binaries; existing diagnostic checks remain bounded. Long press/right click opens the icon action menu; restore/permanent delete enter an explicit batch selection and confirmation flow. Select all scans matching metadata in bounded pages only when explicitly requested, excludes protected rooms from deletion, and reports partial failures. Diagnostic-only categories retain their applicable recovery/repair operation rather than inventing a delete or restore operation. Existing actor-scoped service checks, room leases and per-record validation remain authoritative.

### Node management and child creation

The right drawer uses Explorer-style 20px currentColor SVGs with translated text, including distinct rename, connect and disconnect icons. Single selection exposes Create child node first, then Chat node or Attachment node. The existing creation form and encrypted local upload flow are reused. Child placement queries only a bounded spatial neighborhood. GraphStore atomically writes the node, any encrypted chunks and the directed parent-to-child edge in the same revision-checked transaction; stale revisions, missing parents or degree limits cannot leave an unlinked child. The root creation flow and multi-selection remain unchanged. No SQL or IndexedDB schema migration is needed.

### Portable local repository (directory backup V2)

My Notes → Import repository opens the native directory picker directly, mounts
the chosen directory using the existing account-scoped Mount Registry, and
displays the directory name. Explicit directory selection with native read/write
permission sets the selected mount root to AUTO R/W (0C for new mounts),
without changing X/D or child overrides. Subsequent permissions remain
managed in Mount management. AUTO R allows bounded automatic discovery,
QUERY requires an explicit import/load-more click, and denied root or child
permissions cannot be bypassed. Re-select the folder to restart discovery.
The previous single-file repository remains untouched; it is not automatically
converted or read by the folder importer.

Each note uses a separate `cluster-note-<note-ID>.cluster-notes` file in the
chosen folder. The filename is validated against the contained note ID; other
files and nested directories are ignored. Import advances a native directory
iterator at most six candidate files or 32 entries per page, without collecting
the complete directory. Existing local keys (including recycle tombstones)
are checked before opening file contents. A first page is requested on
selection or entry; additional pages are requested on browsing near the bottom
or by Load more notes. Search is explicitly marked partial until all available
pages have been processed. No background loop loads the entire folder.

Node management → Commit & backup retains Full (replace this note's baseline if changed),
Differential (relative to full baseline), Incremental (relative to last commit).
Both delta modes reject conflicting or absent synchronization baselines.
Every read/write checks existing root and derived child RWXD permissions.
Per-file SHA-256 validates integrity, and writes recheck the same native file,
content and local note revision before publication through a writable stream.
Other notes' files are not read or rewritten by a single-note commit.

My Notes → Local backup offers three modes in an equal-sized single-row modal.
It is strictly browser → selected folder, never an import. An explicit batch
uses metadata cursor pages and one note snapshot at a time. Full rewrites a matching local note's backup baseline only when its verified
materialized content differs; identical snapshots skip native writable creation
(and keep the existing valid delta chain). This applies to single-note full
backup and whole-repository full backup; folder-only files and unrelated files
are preserved (some notes may not have been imported yet). Differential and
incremental use the recorded per-note baseline, create full baselines for new
local notes, skip identical verified snapshots, and preserve both existing
versions on conflicts. Other independent notes continue, with counts and
individual errors shown; an interrupted batch retains confirmed writes. No
folder-wide transaction or cross-device atomicity is claimed. Same-browser operations use Web
Locks; OS/cloud synchronization is not a distributed lock or real-time sync.
Local folder backup has no fixed total byte ceiling. JSON encoding, file I/O and SHA-256 use bounded chunks; the v1 on-disk format and prior hashes remain compatible. The note snapshot/restore still retains its record data in browser memory, so actual device memory, storage quota and filesystem limits apply. ZIP remains single-entry ZIP32 (below 4 GiB including headers). Structural limits (10,000 nodes and 64 deltas per note, existing attachment limits) remain.

The note graph, edges, independent uploads and chat transcripts/drafts/
attachments/favorites are portable. No API keys, permissions, runnable
checkpoints, recycle-bin data or account-wide bills are exported. Imports
re-encrypt using the destination browser key and disable model configuration
until selected. The selected directory contains readable file contents; guard
it appropriately. The explicit backup confirmation retains this warning.
No SQL or IndexedDB schema change.
