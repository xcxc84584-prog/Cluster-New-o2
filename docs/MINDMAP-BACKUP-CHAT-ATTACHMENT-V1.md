# MindMap Backup & Restore × Chat Attachment-only Send V1

Base: `c9e103cb2536453e1509ffb93233da783b892d3c` (PR #113). The three other open PRs #43, #70, #76 were checked; none implements these backup/attachment requirements. No server schema changes are planned.

## Checkpoint A — baseline audit and reuse

| Concern | Existing authority | Decision |
|---|---|---|
| Note selection and navigation | `modules/mind-map-note/index.mjs`, `canvas.mjs`, `loading.mjs` | KEEP current note context, side panel, cursor, committed revision |
| Repository association and native access | `backup-store.mjs`, `permission-registry/mount-storage.mjs`, `mounts.mjs`, `index.mjs` | REUSE mount and R/W policy, per-file permission, native handle/revision checks, account lock |
| Portable format | `backup-format.mjs` (`materialize`, `decodeRepository`, `commitEntry`) | REUSE version 1 `.cluster-notes` JSON and SHA-256 full/delta chain; no parallel snapshot schema |
| Snapshot content | `backup-data.mjs` (`collectNote`, `noteStamp`, `importNote`) | REUSE actor-scoped graph/room/file readers, record budget and scope validation; explicitly exclude API keys, live task tokens and portable permission grants |
| Native binary storage | `graph.mjs`, `chat/storage.mjs` | REUSE chunked attachment reader and destination AEAD; preserve references and existing account scope |
| Restore | `loading.mjs`, `graph.mjs`, `chat/storage.mjs` | ADD explicit verified preview/transactional replacement or copy; conflict fencing is essential because the source graph and chat store have separate IndexedDB transactions |
| ZIP | `modules/chat/history-zip.mjs` | REUSE stored ZIP writer wherever possible; existing note format remains authoritative within the archive |
| Backup UI | `backup-ui.mjs`, `canvas.mjs`, `canvas.css` | EXTEND shared six-row menu and existing dialog, six locale values and theme tokens |
| Attachment message | `modules/chat/panel.html`, `linker.mjs`, API key runtime | FIX the existing attachment early-return and structured input validation; no automatic dispatch, no fake text message |
| Agent execution / accounting | `modules/chat/ai-chat-interface`, `backend/src/plugins/chat-api.mjs`, `usage-ledger.mjs` | REUSE profile, permission, quota, tool dispatch and actual-use accounting; no separate model endpoint or counter |

The existing `NOTE_BACKUP_POLICY` is 64 MiB per portable document, 10,000 nodes, 40,000 records, 64 version-chain deltas, 10,000 messages. This is a bound, not proof that a physical low-resource phone can comfortably restore at that limit. The underlying repository is one file per note and must verify the entire selected note's chain; it need not read other notes. New exports are portable cleartext owner downloads, not encrypted backups; existing warnings and confirmation remain important. New copies must never inherit another actor's authority or API key. An overwrite must not silently elevate or revoke local policies.

## Implemented data paths and compatibility

- `previewRestore` reads the selected mounted note with root **and child** R policy and native capability checks, verifies SHA-256 at every full/delta chain step, reports native source modification time (not an invented backup creation timestamp), version/chain, source ID, current and incoming counts, and unsynced state. `restore` repeats the source and local revision checks, including immediately before publication. The explicit confirmation differentiates replace and new note.
- Replacement stages freshly scoped and encrypted Chat rooms using existing `claim`/`save`; it holds old room leases, refuses protected unfinished tasks, and CAS-publishes the project, graph, new encrypted file chunks, search postings and revision together in the Note IndexedDB transaction. Displaced nodes and edges are retained in the existing recycle stores. New-note import uses fresh scoped identities. Existing note-level policy remains untouched; portable files never grant privileges, and new notes have existing safe default permissions. On ordinary failure unreferenced staging rooms are removed using the existing guarded purge. No source folder data is changed by restore.
- `backup-zip.mjs` wraps exactly one existing verified `.cluster-notes` repository entry using the shared native ZIP writer. Reader accepts only the fixed single-entry stored ZIP32 contract with matching local/central lengths, name, CRC and verified repository SHA-256. No extraction to arbitrary paths or acceptance of compressed archive input. The existing directory import path recognizes this archive and reuses `importNote`; an identical content-hash ZIP is imported at most once per account, including across tabs and reloading. Put the downloaded `cluster-note-*.zip` in the existing repository folder and choose **Import repository**. There is no new management page.
- Chat only transmits files explicitly selected in the committed user-message batch (`modelAttachmentIds`), after pressing send with a personal API key. Unsent local-only files and files subsequently appended to a prior message are not implicitly sent. `model-attachments.mjs` makes bounded native Responses `input_image`, `input_file` and optional actual `input_text` parts. Worker also enforces schema, size/magic, known incompatible models, safe content sources, actor/session and the original profile and task admission. Model capability rejection remains explicit rather than fabricating a response. Ordinary text and no-model local chat remain supported; shared Web mode does not receive personal attachments.
- The UI persists the user message and stable initial task identity before model admission; the per-room send gate and existing DB round receipt prevent duplicated clicks or requests. The user can deliberately retry a failed attachment message with saved files and no duplicate user message; ambiguous outcomes require confirmation because an additional real request may incur usage. The failed message/partial answer is excluded from subsequent unrelated context, without deleting the transcript. Retry receives a new task identity so provider admissions and billing remain truthful.

## Acceptance matrix

| PRD | Implementation/verification |
|---|---|
| 01 | Audit above, current main/open PR review. Existing mount, Chat, ZIP and logging contracts reused. |
| 02 | Mounted preview, missing/malformed/invalid-chain/denied source diagnostics; file mtime honestly labeled. Existing backup unit & browser fixtures. |
| 03 | Two-step confirmed new/overwrite; CAS, source revalidation, old-writer/protected-task denial, transaction abort and recycle-preserving replacement. Browser tests exercise real Note and Chat IndexedDB, a mounted OPFS test handle, explicit failure injection, and unchanged source/permission. |
| 04 | Native ZIP download through existing modal guard; strictly one note, fixed archive entry, bounded CRC stream, cancel before download. Portable source binaries and chat messages re-encrypted on import. |
| 05 | UI download → Python ZIP inspection → existing folder importer → real IndexedDB verify → duplicate import check, preserving semantic node/edge/message/file content after ID remapping. |
| 06 | Actual browser: pure/mixed/multi/plain send, no upload auto-send, oversized batch rejected equivalently, double click one request. |
| 07 | Linker → Worker protocol fixture verifies byte-exact native input and task accounting; provider capability rejection is classified, shared Web cannot bypass the BYOK boundary. Real paid provider not exercised locally. |
| 08 | Pending files survive reload, retry existing user message after failure, observer tab cannot retry; server duplicate admission test; existing multi-tab regression. Unknown upstream outcome explicitly requires user confirmation. No cross-device exactly-once promise. |
| 09 | Existing composer, attachment UI, disabled send during preparation, six localized status/error messages, actual mobile-sized and desktop browser fixture. |
| 10 | Six ordered equal-height side-menu rows only; themed currentColor line icons; 320/1024 geometry, no extra header or badge. |
| 11 | Existing six language keys and theme tokens. Browser checks for all configured palettes plus custom, final results below. |
| 12 | Local test outcomes and remaining limits below; required GitHub Verify, Chromium and Large File Stress must remain green before merge. |

## Twelve-standard mapping

| Standard | Concrete evidence and boundary |
|---|---|
| 01 S classification/chunks | `backup-data.mjs`, `backup-format.mjs`, `backup-zip.mjs`: existing scoped record identifiers; validated SHA manifest chain and native attachment chunks. ZIP record is bounded, not a new storage scheme. |
| 02 S storage/history | `loading.importBackupProject` transaction, recycled displaced graph, local encrypted Chat store; existing source snapshot remains read-only. |
| 03 V validation | `restoreSource`/`noteStamp`/CAS; strict ZIP header/CRC/SHA checks; authoritative model attachment schema; tests inject corrupt or stale source. |
| 04 DS security | Destination AEAD through existing `mindMapFileCodec`, room-bound Chat store; no credential/ACL export; no arbitrary URL or external file ID. Portable ZIP is intentionally readable by holder with explicit existing warning. |
| 05 DS authority | Root+child R and native File System Access permission, actor-bound transaction, old-room lease and protected task check; existing API key/session authorization and profile. Restoring is an explicit owner action, not an AI permission grant. |
| 06 T transfer | Per-note reads, bounded ZIP CRC walking Blob slices, profile request body limits before decrypting attachment data and authoritative Worker validation; format still materializes bounded JSON. |
| 07 T recovery | Stable send and server round IDs, observer fence, deliberate unknown-outcome retry. Restore stages rooms, CAS-publishes live graph and rolls back ordinary failure. Abrupt browser termination across two independent IDBs can leave an invisible staging room for existing orphan audit; no claim of global distributed atomicity. |
| 08 P Task | Existing Note backup service and Chat task runtime, no independent workflow/core, isolated backup transport module and model-input adapter. |
| 09 P translation | Native ZIP transports existing `.cluster-notes` format; explicit verified record remapping; Responses parts built from actual file data with no fake user text. |
| 10 P plugin/events | Existing Note plugin/Chat lifecycle, metadata-only BroadcastChannel updates, backup restore/ZIP success/error audit, model task checkpoints and retry state. |
| 11 P MainCore/Linker | Retain NOTE_BACKUP_POLICY, STORAGE_POLICY, CHAT_POLICY and effective profile; no new capacity inflation or parallel permission/CLI architecture. |
| 12 unified log | Existing `auditBackup` and Chat EC/HTTP diagnostics, provider error code and actual usage. No file bodies or secrets intentionally added to logs. Live Neon/Cloudflare usage and physical handset tests not measured. |

## Resource measurement (synthetic transport only)

`node scripts/mindmap-note-zip-benchmark.mjs {1,8,16}` in separate Node processes, using a synthetic binary converted to the same base64 portable record contract. The helper checks semantic equality and SHA-256. The measured peak RSS includes the process runtime and materialized JSON/base64; it is not the browser/Worker memory peak and not a production capability guarantee.

| Raw attachment | ZIP bytes | Build ms | Verify ms | Peak RSS MiB | Hash match |
|---:|---:|---:|---:|---:|---|
| 1 MiB | 1,398,686 | 152.3 | 189.8 | 68.6 | yes |
| 8 MiB | 11,185,394 | 544.9 | 1,228.0 | 248.2 | yes |
| 16 MiB | 22,370,207 | 1,976.1 | 1,151.4 | 361.9 | yes |

Existing portable format retains 4/3 base64 expansion and full one-note JSON/hash materialization. ZIP slicing bounds the transport work, but this memory evidence means a 64 MiB backup must not be advertised as verified on low-memory phones. No unrelated note bodies are read. No additional SQL, provider or web request is required for local backup/restore. Browser-to-Worker BYOK attachments incur their real base64 wire bytes; existing caps and provider usage reports remain authoritative.

## Local verification and known limits

- Baseline main: Node 299 total (293 pass, 6 PostgreSQL fixture-only skips); Python build suite 7/7; existing real Chromium `mindmap_backup_ui.py` and `chat_ui.py` passed.
- Integrated changes: Node 305 total, **299 pass, 0 fail, 6 skips** (PostgreSQL environment not configured locally). Python build suite **7/7**. Worker + Pages build completed successfully.
- Final feature branches: 45 Chat-related Node tests passed, including the five new attachment tests; backup tests 3/3. Real Chromium `chat_attachment_send_ui.py`, `chat_multitab.py`, and expanded `mindmap_backup_ui.py` passed on their corresponding final source commits. Combined Chat and MindMap backup UI tests both passed. Backup browser includes actual OPFS mount handle (controlled picker, not physical filesystem picker); exact six-row order, 320/1024 layout, six languages, all nine actual preset colors plus custom, corrupt source, child R denial, stale source/local version, competing exclusive room lease, injected IDB transaction abort, recycle-safe restore, restore new, native ZIP download/import and repeat-import dedup.
- The Worker provider adapter test uses an HTTP/SSE fixture, exercising actual request packing, validation and recorded provider replies, not paid live model access. No physical handset, physical folder chooser, production sign-in, live supplier capacity, real cloud CPU or full 64 MiB restore stress test was performed. The current profile, file limits, local-only shared Web behavior and native filesystem availability still apply. User explicit retry of an uncertain outcome can cost new provider usage. Existing local orphan audit is the recovery boundary for a crash between Chat staging and Note publication.
- No SQL migration, new cloud secret, new provider, or new tool/permission architecture. GitHub checks are pending at the time of this written report; do not merge until Verify, Chromium, and Large File Stress are successful.
