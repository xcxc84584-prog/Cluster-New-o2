# V15 chat model setup and local history

## Scope and entry point

In the authenticated Worker workspace, open Chat and use its top-left History button. The V15 prototype is the source for the three-part layout (search/tag controls, independently scrolling rooms, selection footer) and operation/confirmation dialogs. The V10.3 chat layout, six app languages, and inherited global palette are unchanged.

- Model setup retains the user's prior model, quota, API key input and binding. The legacy room field `bound.wps` is tolerated and retained, but no longer controls tool exposure. WPS still goes through the same authenticated browser dispatcher with account, device, Session, command allowlist and RWXD/approval gates. No new network or database permission is needed.
- History uses cursor pages of six room summaries. Tags intersect (AND); keyword search matches title, Markdown, attachment names and draft text across all rooms, not just visible rows. Dates follow Asia/Taipei. Short tap opens; drag cancels holding; long press, right-click and Shift+F10 open the menu.
- Selection is based on stable room IDs and survives paging; the filter is locked while selecting. Select all uses every matching ID. The final confirmation is separate for delete and ZIP. On delete, the payload, search record, summary, current-room pointer when applicable and that room's credential are updated in one IndexedDB transaction. Other rooms, credentials and the separate unified log remain.
- ZIP format: `chat-N/chat.md` and `metadata.json`, with original binary attachment contents (including pending draft attachments) in each room folder. Exports omit API keys, model bindings, run logs and usage. File names are sanitized. Export is local to this device; corrupt inputs fail the whole export. Resource limits are 100 MiB and 10,000 ZIP entries; select a smaller batch if needed. History ZIP is an export format, not the old single-chat JSON import format. That existing single-chat import/export stays unchanged.

## V14 → V15 storage change

On an actor's first V15 open, the existing encrypted monolithic V14 snapshot must be decrypted once. Room, summary and search payloads plus the active pointer are encrypted separately with the existing non-extractable browser key using Web Crypto. A single transaction installs them and removes the obsolete V14 snapshot; an aborted migration does not delete the source. The DB key exposes the actor namespace and opaque room IDs; the descending history index exposes sort timestamps, not titles, text or attachment names. A history browse only reads summaries; filtered search reads separate encrypted search text when needed. Startup thereafter loads only the current room. The existing same-origin, same-device trust boundary and single-writer restriction remain.

No Neon migration. An older V14 HTML/Worker bundle cannot read the upgraded IndexedDB. If rolling back UI, retain the V15 reader or provide a tested reverse migration first; do not clear the user's browser storage.

## Standards and verification boundaries

- 01–04: split room data, searchable metadata and search terms; encrypted payloads with actor/room/type context and atomic migration/save/delete. Compatible with existing local-only retention; no new cross-device sync, standardized binary-slice reassembly or 3-2-1 backup.
- 05–07: reuse unchanged WPS authority and interrupted-run behavior. This UI update adds no new remote transport and does not implement 16 transport scenarios or transferable session certificates.
- 08–11: history UI, actor store, ZIP and existing WPS linker have separate APIs. MainCore continues to supply the single release version. Sorted paging and cross-module dispatch stay out of MainCore.
- 12: history operations report through the existing browser USER collector, with fixed English event text, source module, outcome/count and duration/operation ID for confirmed delete/export. No raw search query, room name, attachment name, contents or key is logged. No changes to server system audit retention.

CI uses real Chromium with emulated touch, real IndexedDB, controlled OAuth/provider fixtures, and separate PostgreSQL service tests. This is not formal production verification on a physical phone or a real model provider account.
