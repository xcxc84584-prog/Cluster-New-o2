# V30 takeover: AI Profile V3, Stream and Markdown acceptance

Reviewed PR #47 at e49be49. It already had profile migration, Worker hard bounds and quotas, encrypted staging, chunk verification / resume, mounted Markdown operations with version checks, and Chat tool progress. Its first CI failed at browser navigation during the recovery fixture. Product and fixture changes here keep V30 draft on the same branch; no SQL or deployment.

## Effective V2 → V3 limits before live clamps

Each column reports the tier after static hard caps, **not demonstrated capacity or upstream model support**.
| Level | outputTokens | rounds | history | requestBytes | tools | artifactFileBytes | artifactRoomBytes | modelMs | taskMs |
|---|---|---|---|---|---|---|---|---|---|
| L0 | 512 → 512 | 1 → 1 | 16 → 16 | 128 KiB → 128 KiB | 0 → 0 | 0 KiB → 0 KiB | 0 KiB → 0 KiB | 30 s → 30 s | 60 s → 60 s |
| L1 | 1024 → 4096 | 3 → 8 | 32 → 32 | 256 KiB → 1 MiB | 4 → 16 | 64 KiB → 64 KiB | 1 MiB → 1 MiB | 60 s → 90 s | 180 s → 300 s |
| L2 | 2048 → 8192 | 6 → 16 | 64 → 64 | 512 KiB → 2 MiB | 12 → 32 | 256 KiB → 256 KiB | 4 MiB → 4 MiB | 120 s → 180 s | 300 s → 900 s |
| L3 | 4096 → 16384 | 12 → 32 | 128 → 128 | 2 MiB → 4 MiB | 24 → 64 | 512 KiB → 512 KiB | 8 MiB → 8 MiB | 180 s → 240 s | 900 s → 1800 s |
| L4 | 8192 → 32768 | 24 → 64 | 256 → 256 | 2 MiB → 8 MiB | 48 → 128 | 1 MiB → 1 MiB | 16 MiB → 16 MiB | 180 s → 300 s | 900 s → 3600 s |
| L5 | 16384 → 65536 | 48 → 128 | 500 → 500 | 4 MiB → 16 MiB | 96 → 256 | 2 MiB → 2 MiB | 32 MiB → 32 MiB | 180 s → 420 s | 900 s → 7200 s |
| L6 | 32768 → 131072 | 96 → 256 | 500 → 1000 | 8 MiB → 16 MiB | 192 → 512 | 8 MiB → 8 MiB | 32 MiB → 64 MiB | 180 s → 540 s | 900 s → 14400 s |
| L7 | 65536 → 262144 | 128 → 512 | 500 → 2000 | 16 MiB → 16 MiB | 256 → 1024 | 16 MiB → 16 MiB | 32 MiB → 128 MiB | 180 s → 600 s | 900 s → 28800 s |

INF no longer implies that the user can use every global maximum: the Worker applies its configured provider cap and current managed-Web quota per request. Without verified provider configuration, the Worker uses a 65,536-token fallback ceiling, not a promise that a model accepts that output size. The 16 MiB body and buffered-body limits remain, as do tool argument 1 MiB, result 512 KiB, provider SSE 32 MiB and per-event 4 MiB, and managed-Web 10k visitor / 100k member daily tokens. HTTP/JSON and model limits are independent; never infer context length from bytes. Model-supplied fields cannot change any effective cap.

Storage keeps per-file, aggregate room and document ceilings. Artifact and renderer remain independent. For large Markdown, the viewer decodes at most 512 KiB as an explicitly partial, read-only source preview beyond the 2 MiB full-render gate. Newly uploaded, imported or exported large Markdown attachments use 384 KiB encrypted binary blocks in IndexedDB schema 4. Listing does not open body records. Preview decrypts only the blocks overlapping the first 512 KiB; Viewer download and History ZIP read blocks incrementally without rebuilding a Base64 attachment. Older single-record attachments remain compatible and may still decode in full at the storage boundary. Artifact authoring state still stores the draft as text; the older JSON portable export still assembles attachment bodies in memory.

Transfer staging uses the smaller of 256 MiB and estimated free browser storage less an 8 MiB reserve when available. This estimate is not a reservation or a deployment capacity claim. Quota errors still fail closed. Internal mounted Markdown reads automatically switch to bounded UTF-8 windows when the provider-safe result size would not fit; they return a version and byte cursor. Mounted Markdown create, write and append also choose the route from trusted UTF-8 byte sizes (append includes the existing file); patch always reads and writes through bounded windows. The large-write path uses the browser’s temporary writer, validates UTF-8 before publication, and repeats permission and version checks. Explicit WPS Direct behavior is unchanged. The 8 MiB Direct threshold, one 1 MiB chunk at a time, existing MCP JSON limit and authorization gates remain. A 1 MiB raw chunk encoded as Base64 cannot fit a 1 MiB **model argument**; it belongs on a separate data path. Browser staged sessions bind the file path as well as actor, mount, revision and session. Internal chunk loops and rendering do not increment Chat's AI tool count; a separate model-issued tool call still counts normally. Large document index/search limit their output to a bounded page but currently scan the source for the version; they are not incremental persisted indexes.

## Measured, not simulated as production

- Local headless Chromium with real IndexedDB and OPFS: 1,665,000 UTF-8 bytes, two durable chunks, reload on a stable same-origin page, replayed commit receipt, exact content check; one observed wall-clock run 0.836 s (includes page navigation, encryption/verification and commit). No native picker or real MCP transport was used.
- Controlled provider-stream Chromium regression: 360 deltas, 30 text paints, 10 room writes, preserved scroll (one local run). This is not a production model or throughput result.
- Unit tests cover provider/account clamp precedence, L0, low disk estimates, and UTF-8 preview boundary; Node also exercised the routing boundary around 8 MiB using synthetic blobs.

### Follow-up: automatic mounted Markdown writes

Headless Chromium using real OPFS operations behind a controlled mount/permission adapter appended four bytes to an existing 8 MiB + 1 byte document: 8,388,613 final bytes, nine chunks, **505.8 ms in one local successful run**. Aborting after the first chunk left the prior content unchanged; a separate unit fixture covers a source version changing before commit and fake write I/O failure. This confirms one browser and size, not a native picker mount, exhaustive fault matrix, 256 MiB capacity, or a provider/API throughput claim.

Existing-file Markdown overwrite/append/patch in Stream mode persist encrypted blocks and isolated progress for six minutes. After a reload, retry the identical command from the same account and unchanged mount with its original version; already durable blocks are not staged again. Publication still uses a native temporary writer. If an unknown outcome has persisted the intended hash, the retry acknowledges success only when the current file matches that hash; otherwise it does not write again. Small Direct writes and creating a new file do not use this journal. The browser does not automatically replay a pending model action. Inline CLI content is still materialized within existing JSON/model/Direct limits; no new reference-based path for arbitrarily large writes was added. Existing file version checks cannot guarantee atomic compare-and-swap against external edits in the final validation-to-close interval on all file systems.

## Still not ready for production acceptance

No physical-device capacity/RSS sweep, production Worker load test, real model context/maximum-output test, or external MCP end-to-end/NAS mount test. The 256 MiB stage ceiling is not verified as working capacity. A stable task snapshot and per-request quota/clamp are intentionally separate. This work does not add model context discovery, blob-backed large Artifact draft storage or fully generalized cross-tab/native filesystem recovery. Re-open any unstable environment tests rather than certifying or merging the draft.

Design references: [Cloudflare Worker Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/); [tus resumable upload protocol](https://tus.io/protocols/resumable-upload) for offset/retry separation, without claiming wire compatibility.


## Twelve-standard status for this review

| Standard | Status | Evidence and outstanding work |
|---|---|---|
| 01 S classification/chunks | PARTIAL | Offset and independent digest tests; generalized data plane not covered. |
| 02 S storage/history | PARTIAL | Chromium durable staging and reload; no cross-device backups or existing Artifact draft migration. |
| 03 V validation | PARTIAL | Hash, version, missing/corrupt chunks and UTF-8 tests; full fault/format matrix outstanding. |
| 04 DS data security | PARTIAL | Scoped encrypted staging; full trust/key lifecycle matrix not certified. |
| 05 DS permissions | PARTIAL | Existing RWXD tests and mount scope preserved; live native grants and full matrix unverified. |
| 06 T transfer | PARTIAL | Bounded single-channel chunks and mounted Markdown read/write routing; durable auto-write resume, reference transport and live MCP outstanding. |
| 07 T recovery/session | PARTIAL | Real Chromium reload and replay test; native restarts, cross-device transport and other crash points unverified. |
| 08 P Task unit | PARTIAL | Resource linker Code/Key File and tests; admin registry ingestion not added. |
| 09 P component boundaries | PARTIAL | Existing WPS and Artifact gates remain; no complete adapter parity evaluation. |
| 10 P plugins/events | PARTIAL | Existing Chat progress and chain hooks; all UI phases and lifecycle not certified. |
| 11 P parameters/versions | PARTIAL | Central typed clamps, saved V2 migration and four domains; device/transport calibration and provider-context negotiation not complete. |
| 12 Logging | PARTIAL | Effective output budget and counts at the existing usage event; full log retention and replay matrix not certified. |


### Web Command catalog

The same registry exposes md file, md fold and md document in the command tree, search and catalog export. There are twelve internal leaf commands; the descriptions are shared with their six-language WPS definitions. A leaf edits the backing WPS rule rather than creating a second authorization state. WPS Stream is active and listed once; only WPS Collab is marked reserved. Artifact Markdown and the external WPS-only parser are unchanged.


### Large attachment migration and acceptance

Schema 4 adds an independent chunk store. Schema 1–3 upgrades retain existing records (no eager rewrite of already split schema 3 attachments). The encrypted manifest and encrypted blocks commit in the same transaction as room/message metadata. Blocks are authenticated against actor, room, attachment and index; deleting a referenced attachment or a room removes its chunk records. Older clients must reload to read a schema 4 database. No server SQL or change to model input limits.

Chromium covers a real 3.3 MB UTF-8 browser upload and restart: listing reads zero blocks, source preview reads only two of nine blocks, Viewer download and History ZIP match the original bytes, and removing the pending file removes its blocks. The archive still assembles its final size-bounded ZIP Blob; it is not a constant-memory filesystem streaming export.
