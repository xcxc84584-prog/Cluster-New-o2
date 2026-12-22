# Mind Map Note V1

This browser-only plugin is registered in the existing workspace page table.
`index.mjs` exports `attachMindMapNote(host)` and an idempotent `dispose()`
handle. The existing workspace owns visibility, authentication, localization,
palette, toolbar, and responsive Explorer layout. V1 is an intentionally blank
main-content surface: no editor, notes, callbacks, storage, API, or commands.

Future V2 modules can use this boundary to mount a mind-map engine, manage
nodes and edges, and connect approved local storage, Artifact or WPS CLI
adapters. They must retain the current actor and authorization boundaries;
none are enabled or registered by V1.
