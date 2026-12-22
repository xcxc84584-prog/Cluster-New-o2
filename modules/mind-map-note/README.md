# Mind Map Note V2 — project shell

The Notes entry is registered in the existing authenticated workspace, directly
below Chat. The global toolbar, Explorer, language setting and palette remain
owned by the workspace; the plugin never creates or replaces a toolbar.

## Implemented
- Responsive single-column grouped note list, local keyword search, and an **embedded** Create note button.
- Long press, right click or Shift+F10 opens the shared Chat modal interaction pattern with Delete and Rename. Delete requires a second confirmation.
- Accessible create dialog with required name (up to 120 characters).
- Opening a project shows its name, a Back to notes action and an otherwise
  empty editor surface. There is no mind-map editor or node manipulation yet.
- Six language labels, updated live through the workspace language selector.
- Existing CSS theme tokens (`--bg`, `--panel`, `--fg`, `--border`,
  `--hover`, `--muted`) with no hard-coded light/dark palette.
- Project metadata persists only in this browser's IndexedDB, scoped by
  authenticated account kind and ID. Same-origin, same-account tabs receive
  BroadcastChannel notifications and reread committed IndexedDB data; a
  storage-event fallback also notifies tabs. No cross-device synchronization.
  Legacy localStorage project lists are imported transactionally, deduplicated
  by ID, and removed only after complete, unchanged migration. Conflicting or
  malformed legacy records remain available for recovery. The UI does not imply server persistence.
- Idempotent `attachMindMapNote(host,{accountId,language})` and `dispose()`;
  lazy loading and page epoch guards remain in `ui/workspace.js`.

## Deliberately not implemented
No server database/SQL, cross-device sync, import/export,
node/edge editing, AI tools, CLI, WPS mount writes, or permission expansion.
A project is currently a name and opaque local ID, not a document.

## Security and lifecycle
Account scope is passed by the authenticated workspace. Project names are
rendered with textContent (not injected as HTML). Storage errors do not report
creation success. Switching away disposes the plugin DOM; reopening reads
the current account's local list. Logout uses the existing workspace lifecycle.
Browser storage is device-local and may be cleared by the browser. The create
dialog shows the six-language data-loss warning in a borderless, left-aligned collapsed disclosure beneath the input.
The committed data remains local; storage/export features are outside V2 scope.
The create dialog blocks repeated submissions and cancellation while a write is
pending; committed writes notify other tabs even if the view is disposed.
A resumed/focused tab rereads its own committed records. Rename and delete verify the selected account, project ID, and current name inside a single IndexedDB transaction; stale operations are rejected. A deleted legacy project leaves only an ID tombstone so an old migration cannot restore it.

## Verification
`tests/mind_map_note_ui.py` exercises the authenticated browser fixture,
Explorer geometry, palette, six languages, global toolbar, create/open/back,
responsive widths, reload, concurrent same-device writes, account isolation,
legacy migration, search, management gestures, rename, confirmed deletion, and Chat iframe preservation. Run with the existing
Chromium CI suite; do not merge until required checks are green.

## Future integration boundary
A later release may add a document model and editor behind this plugin, with
an explicitly authorized persistence adapter. Do not bypass the existing
workspace account/permission boundary.


## Note Loading Engine V1
The project list reads metadata through the IndexedDB V3 `live-order` compound
index `[accountId, createdAt, id]`; deleted rows are not indexed. A page contains
20 projects (one key lookahead). A 100-record sliding cache and 76px virtual rows
render only the viewport and six overscan rows per edge, and page in either
direction with a keyset cursor. Search and list have independent cursor windows
and scroll anchors; returning to a note/list preserves the anchor. Session
storage holds only the account-local tab's reading positions, not note contents.

The local word index maintains compound unigram/bigram posting keys in a native
multi-entry index, ordered by account, gram, creation time and ID. One derived
record write per project replaces individual JavaScript posting writes. Search normalizes NFKC + case, selects a rare
representative gram, intersects another when present and verifies the literal
substring. It scans at most 128 postings per transaction, yields between slices,
and returns at most 20 results. Search debounce/generation fences reject stale
queries; while a backfill runs, the indexed older prefix and unindexed newer suffix are
searched in disjoint bounded ranges with exact matching. The foreground search
pauses backfill to avoid competing for database transactions and need not wait
for the entire index. Background progress remains visible; no partial result
set is mislabeled as complete.

V3 backfill runs in resumable 64-record transactions with per-account checkpoints. V2 prerelease
derived postings may be rebuilt; no project metadata or tombstones are removed.
The old store and IDs remain; mutations and postings update atomically alongside
a committed revision. A contiguous cross-tab event carries only the changed ID
and revision; gaps or in-flight conflicts reload only bounded visible cursor
windows. Existing tombstones prevent restored legacy records. Neither account
data nor the local text index is uploaded. No Neon migration is required.
MainCore owns NOTE_LOADING_POLICY. Future editor content remains separate from
this metadata-only list.

`tests/note_loading_ui.py` seeds 10,000 legacy metadata rows in real Chromium,
forbids project getAll, measures cursor reads and DOM count, verifies backward
paging/cache cap, full database searches, anchor recovery and persisted migration
checkpoints. Timings are local synthetic fixture measurements, not real device FPS.
