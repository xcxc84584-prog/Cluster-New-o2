# Mind Map Note V2 — project shell

The Notes entry is registered in the existing authenticated workspace, directly
below Chat. The global toolbar, Explorer, language setting and palette remain
owned by the workspace; the plugin never creates or replaces a toolbar.

## Implemented
- Responsive notes project list with an **embedded** Create note button.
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
  Legacy localStorage project lists are imported transactionally and removed
  after successful migration. The UI does not imply server persistence.
- Idempotent `attachMindMapNote(host,{accountId,language})` and `dispose()`;
  lazy loading and page epoch guards remain in `ui/workspace.js`.

## Deliberately not implemented
No database/SQL, cross-device sync, import/export, note rename/delete,
node/edge editing, AI tools, CLI, WPS mount writes, or permission expansion.
A project is currently a name and opaque local ID, not a document.

## Security and lifecycle
Account scope is passed by the authenticated workspace. Project names are
rendered with textContent (not injected as HTML). Storage errors do not report
creation success. Switching away disposes the plugin DOM; reopening reads
the current account's local list. Logout uses the existing workspace lifecycle.
Browser storage is device-local and may be cleared by the browser. The create
  dialog shows a six-language warning that data can be lost and that future
  built-in storage/export features are not yet available.

## Verification
`tests/mind_map_note_ui.py` exercises the authenticated browser fixture,
Explorer geometry, palette, six languages, global toolbar, create/open/back,
responsive widths, reload and Chat iframe preservation. Run with the existing
Chromium CI suite; do not merge until required checks are green.

## Future integration boundary
A later release may add a document model and editor behind this plugin, with
an explicitly authorized persistence adapter. Do not bypass the existing
workspace account/permission boundary.
