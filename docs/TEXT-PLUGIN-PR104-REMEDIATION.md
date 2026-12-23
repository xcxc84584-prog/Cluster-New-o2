# PR #104 remediation / acceptance ledger

Baseline PR head: a8ce5f5ad84b51ab6821366ae74b53c7cdc021e0; main: 189534f967840fd025fb08fafbd94ef80a2e1c29. This ledger is an evidence inventory, not acceptance of all features. The original 50-item V1.3 PRD and the 25-item V1.4 remediation PRD are complementary. Do not merge until the 25-item acceptance gates are satisfied and the owner authorizes release.

## R01: CI root cause

Both original Chromium jobs ([51310796265](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/51310796265), [51310752965](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/51310752965)) first reported a failed dynamic import of `/assets/wps/index.mjs`, then 13 dependent suite failures (Chat readiness, notes, attachments). Both Verify jobs passed. The new Text import graph reached Artifact modules absent from both the Worker and HTTPS fixture allowlists; the builder already packaged those files. A new actual Worker route test reproduced **404** for `/assets/artifact/lifecycle.mjs` before the fix, and passed after the fix. The fix shares an explicit Artifact asset allowlist, not a permissive wildcard. Unknown module paths remain 404 and no DB access is used for static modules. Full CI must still run on the new head; this establishes the initial common import failure, not that every subsequent test is independently resolved.

The existing `artifactCliRegistry → command-core UI_COMMANDS → WPS panel` already includes Text. The browser test now checks all 11 nodes, all six locale descriptions, CLI download, a denied patch, a QUERY-approved patch and separate content payload. No hardcoded parallel UI or bypass was added. Local actual Chromium fixture passed; it is not a production model acceptance test.

## Original 50-item coverage (R02)

I = Implemented, W = Wired to intended authority, T = Tested at intended boundary, M = Measured (actual performance), R = Released. Y yes; P partial/isolated only; N open/no evidence; — not applicable. Tests cited are source evidence unless explicitly identified as re-run. All R are N while PR #104 is open. A pure helper is never counted as wired. No live Cloudflare or Neon resource measurements are claimed.

| PRD | Scope | I | W | T | M | R | Evidence and remaining gate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | baseline | Y | Y | Y | — | N | commit/tree pinned; GitHub runs above |
| 02 | standards | P | P | P | — | N | standards mapping below; final review remains |
| 03 | resource inventory | P | P | N | N | N | agent.mjs, chat-api.mjs, storage.mjs; real query counters missing |
| 04 | benchmark | P | P | P | P | N | scripts/text-plugin-benchmark.mjs; no 96-room browser I/O |
| 05 | capacity calculator | Y | P | P | N | N | benchmark model only, no real CU/egress |
| 06 | lifecycle core | P | P | P | — | N | lifecycle.mjs; text-plugin test PRD-06/07/08/09; MD/PDF still legacy |
| 07 | metadata split | P | N | P | N | N | createDocumentScopedStore helper only; cli full load/save |
| 08 | migration | P | N | P | — | N | migrateArtifactState/rollbackArtifactState; browser persistence pending |
| 09 | atomic commit | P | P | P | — | N | verifyCasGuards, CLI receipt; durable single-doc transaction pending |
| 10 | store stress | P | N | N | N | N | isolated benchmark; 96 docs browser test pending |
| 11 | text core | Y | Y | P | — | N | text.mjs + text-engine; filename/UTF-8 tests |
| 12 | Direct Blob | P | P | P | N | N | DIRECT_BLOB draft still string; host payload and memory acceptance pending |
| 13 | Chunk manifest | P | P | P | P | N | text-engine manifest/range; JSON bodies inline in doc |
| 14 | CoW | Y | P | P | P | N | append/patch engine test; persistence/GC pending |
| 15 | incremental hash | Y | P | P | P | N | deferred SHA helper benchmark; real I/O unmeasured |
| 16 | create | Y | Y | P | — | N | registry/text-plugin lifecycle test; browser/API E2E pending |
| 17 | write/append | Y | Y | P | — | N | lifecycle test; final security rescan pending |
| 18 | read/range | P | P | P | N | N | UTF-8 range test; unrelated docs decrypted |
| 19 | patch/validate | P | P | P | — | N | text-plugin lifecycle test; persistence failures pending |
| 20 | commit/export/delete | P | P | P | N | N | lifecycle; no-op/large export and actual attachment pending |
| 21 | registry | Y | Y | Y | — | N | artifact_command_ui.py re-run; 11 commands/6 languages/permissions/download |
| 22 | Chat Linker | P | Y | P | N | N | chat/linker.mjs; actual Text generation chain pending |
| 23 | tool schema | Y | Y | P | — | N | backend/src/plugins/chat-api.mjs; live provider not tested |
| 24 | attachment host | P | Y | P | N | N | artifact-host.mjs, storage.mjs; Text native MIME/reload acceptance pending |
| 25 | viewer/download | P | P | N | N | N | no full virtualized Text Viewer; sandbox tests pending |
| 26 | MCP catalog | Y | Y | P | — | N | backend/src/agent.mjs and WPS command catalog; one wps root |
| 27 | remote scoped text | P | P | N | — | N | remote-artifact dispatch; Text cross-room/session tests pending |
| 28 | WPS Direct | P | P | P | — | N | existing wps tests; new Text file lifecycle E2E not shown |
| 29 | WPS Stream | P | P | P | N | N | stream/core/session; Text large-file resume acceptance pending |
| 30 | consent/owner | P | P | P | — | N | existing command core and task checks; Text revoke test pending |
| 31 | settlement | P | N | P | — | N | text-collab createTextSettlement; isolated test |
| 32 | compact transaction | P | N | P | N | N | text-collab compaction; authority integration pending |
| 33 | manifest CAS merge | P | N | P | — | N | text-collab; actual dual Agent merge pending |
| 34 | lease/fencing | P | N | P | N | N | verifyLeaseFence/renewLeaseLightweight helper not authoritative |
| 35 | recovery | P | P | P | — | N | generic Collab/CLI receipts; Text unknown outcome test pending |
| 36 | polling | P | P | P | N | N | adaptivePollIntervalMs hint; client compliance unmeasured |
| 37 | claim | P | P | P | N | N | ui/agent-bridge.mjs existing backoff; no new claim integration |
| 38 | heartbeat | P | N | P | N | N | renewLeaseLightweight helper |
| 39 | delta/snapshot | P | N | P | N | N | buildBoundedRuntimeSnapshot helper; actual delta store missing |
| 40 | outbox batch | P | N | P | N | N | collab-outbox drainBatched delegates to absent SQL adapter |
| 41 | security | P | P | P | — | N | text-security tests and filename limits; stale security metadata risk |
| 42 | GC | P | P | P | N | N | collectUnreferencedChunks; durable ref graph fault injection pending |
| 43 | faults | P | P | P | — | N | text-plugin missing/corrupt chunk tests; real IDB/SQL failure matrix pending |
| 44 | resource metrics | P | P | P | N | N | local benchmark; cloud instrumentation incomplete |
| 45 | CI resource gate | P | N | N | N | N | actual hard guard limits; no performance regression CI |
| 46 | Text E2E | P | P | N | — | N | CLI fixture only; chat, model, MCP all needed |
| 47 | regressions | P | P | P | — | N | original CI failed; R01 fix awaiting full new-head CI |
| 48 | cloud capacity | N | N | N | N | N | isolated staging absent; no production load |
| 49 | gradual deploy | N | N | N | — | N | no production deployment or irreversible schema migration |
| 50 | handoff | P | N | N | N | N | ledger partial; all gates open |

## Twelve standards recheck

Compared against the original FromClusterNote standard, including its appendix, not solely the PR author's standards summary. Below records the remaining acceptance gaps; it does not redistribute the user's specification.

1. S data classification/slices: manifest exists; independent durable chunk store, actor scope, integrity and ordered reconstruction still need formal-path tests.
2. S history: change record exists; atomic doc/receipt persistence, historical GC references, rollback and restore need verification. No 3-2-1 external backup claim.
3. V validation: integrity/version helper exists; persistent invalid draft results and stale validation prevention remain open.
4. DS security: scan and AEAD helpers exist; browser account encryption remains mandatory; final content scanning, non-executable preview and key lifecycle need checks.
5. DS permissions: 32-value RWXDA helper test exists; actual command/session authority must remain the existing DENY/QUERY/AUTO system with immediate revocation.
6. T transmission: chunk/stream core exists; bounded export and the transport/network topology acceptance matrix remain open.
7. T checkpoints: existing receipts and leases must survive unknown outcomes, revoked sessions and interruption; no helper alone establishes this.
8. P Task: pluggable formats available; prove bounded end-to-end Task contracts.
9. P blackbox/translation: explicit lossy guard available; native filename/MIME and no silent truncation remain E2E gates.
10. P plugin/event chain: lifecycle controller and Linker helpers available; verify actual runtime lifecycle and events.
11. P MainCore/SubCore/Linker: shared resource policy and multi-Linker design present; no singleton constraint from Appendix A; actual authority wiring pending.
12. Logging: structured local logging/redaction exists; Appendix A requires exact error reason and code location across actual Task/HTTP/PERF boundaries; inspect complete production chain and archive/retention separately.

## Remediation acceptance gates

- R01: common failure reproduced and corrected; local worker and command UI passed, full updated-head CI pending.
- R02: original 50-item preliminary evidence inventory and standard source reviewed; final source-level and live test cross-reference remains ongoing.
- R03–R05: authority interface, migration, and reproducible real-path benchmark not yet accepted.
- R06–R10: durable document/chunk store and text correctness not yet accepted.
- R11–R15: command tree proven by R01; end-to-end Chat/MCP/export/viewer not accepted.
- R16–R20: Collab authority and cost optimizations not accepted.
- R21–R25: security, fault injection, isolated cloud benchmarking, complete CI and owner-authorized merge/deploy pending.

No irreversible SQL migration is included in R01. Rollback is the focused asset/test commit revert; do not deploy an old head with known missing modules.

## R03/R04/R06 — first durable authority integration

The actual Chat store now upgrades IndexedDB to version 10 (new encrypted `artifactDocuments` store) and migrates a room's schema 1 state to a schema 2 catalog and separately sealed document records. Catalog and all migrated documents publish in one IndexedDB transaction; transaction failure retains the schema 1 record. Earlier inline PDF streams are handled by the existing migration before splitting. Actor + room + document AAD binds each body. The catalog holds only budget/version/stream metadata, receipts and repair reservations. Normal CLI commands use `openScoped(target)` and write only the target plus catalog/receipt in one transaction, protected by room lease, shared per-room command Web Lock and catalog epoch/generation CAS. Cross-room deletion also removes the scoped body records. The legacy load adapter reconstructs schema 1 for explicit whole-room access; legacy writes cannot replace a schema 2 catalog. Explicit `rollback()` atomically reconstructs schema 1, removes scoped bodies, and preserves binary stream references. Rolling back deployed code to an IndexedDB-v9-only build is **not** a direct downgrade: any release rollback must keep the version-10 compatibility reader or use the current app's schema rollback before a compatible build. No production deployment or Neon schema change was made.

Real Chromium IndexedDB fixture, `tests/artifact_scoped_storage_ui.py` (now in CI): seeded 96 MD documents, injected migration transaction abort, verified original docs, migrated, appended one doc via actual CLI, injected stale CAS and write abort, rolled back/remigrated and reloaded; confirmed room deletion removes all scoped documents. On the same synthetic corpus the scoped append was 22.8 ms versus legacy full-room CLI 105.9 ms (single wall-clock sample, not p95 or physical phone). Local ciphertext reads 73,705 versus 3,542,610 bytes (~48.1× fewer); writes 35,700 versus 1,771,350 bytes (~49.6× fewer). Scoped document-body counters: exactly 1 read, 1 write; there are additional encrypted catalog I/O operations. Neither is a cloud CPU or SQL measurement.

Remaining: R03 independent content-addressed chunk/receipt stores and explicit reference GC, R04 release rollback and interruption edge cases, R05 multi-size latency percentiles and cloud resources, R06 full regression CI. Text chunks are still in the targeted encrypted document, not in independent durable records yet (R07). No claim that the full G-A/G-B gates are accepted.

## R07–R10 — independent Text chunks, final validation and history

Database version 11 adds `artifactTextChunks`. Schema 2 catalog's `chunkFormat:1` activates a shared per-actor/per-room SHA-256 keyed encrypted chunk store. Complete legacy schema 1 or pre-release schema 2 inline chunks are split atomically; each ciphertext uses actor, room and digest as authenticated data. Integrity failure aborts migration; old source remains intact. Scoped document metadata records only sorted chunk references, not base64 bodies. Range reads prefetch only the intersecting chunks (+ UTF-8 boundary bytes), append prefetches only a partial tail, inspect/delete no chunks. Full validation, patch and read still need the target's full draft. No unrelated document bodies are read. The catalog retains the reference union across draft, committed and history manifests; zero-reference chunks are removed in the same transaction as the new body and receipt. New immutable chunks and catalog publish atomically, so there are no independent pending chunk writes to garbage-collect. Explicit rollback reconstructs legacy inline chunks, atomically removes both split stores, and requires a compatible DB-version-11 reader for rollback deployment. Never attempt IndexedDB version downgrade.

Security metadata is explicitly stale after partial edits (not a false safe verdict), final validation rescans complete text, binds findings to SHA-256, and integrity checks verify sealed manifests, tail and range chunks. Invalid validation persists DRAFT + error location + repair hint and invalidates commit eligibility. Commit re-verifies validated content; identical materialized bytes retain prior version/commit sequence/history and only necessary state metadata changes. Old direct version bytes are retained in new history records; historical bytes count toward room limits conservatively. Export checks content hash and scans actual exported text; the later R14 memory work is still required.

Local verification: Chromium scoped 96-document test including migration + transaction abort + rollback + exact one-document read/write; independently shared Text chunks (three shared hashes, no duplicate writes), range one chunk read, append one tail read/one write, delete leaves the other note's shared chunks intact, identical commit does not advance version, missing chunk failure persists and blocks commit. Node Text/MD lifecycle tests cover cross-boundary HTML append/patch detections and prior direct-version bytes. These are synthetic browser/unit results, not provider or cloud load tests.

Residual R01: first fix head a5d908b Verify passed; original import failures were removed across 13 suites. Remaining workflow failure `chat_multitab.py:377` (observer waiting-for-tool stream). Local run reproduced once; a diagnostic-only rerun passed unchanged; another stressed run failed earlier on observer reload. Treat as still unresolved race, not a completed CI gate. No test assertion has been reduced. Next head must pass full CI and any repeated failure must be investigated.

## R11–R15 — command tree, runtime gateway, native attachment and bounded viewer

The command-UI regression traverses all eleven Text commands from the real Registry, searches their descriptions in six languages, and tests the existing DENY/QUERY policy editor and CLI download. CI at 8823abc (run 51315471795) passed both Verify and Chromium; subsequent heads must be independently checked.

The remote artifact command gateway had a hard-coded md/pdf format allowlist even though the catalog advertised Text. It now includes text without changing session/ownership/consent checks. The command-core integration tests exercise Text create/write/validate/commit/export and reject a mismatched MCP session and published mutation. This is a gateway/dispatcher fixture, not an external MCP client on production.

Committed text streams are exported as native Blob parts after ordered chunk integrity, length and total SHA-256 verification; no whole-file UTF-8 reconstruction for the normal sandboxed path. Direct and legacy-security records still require final content validation. Native Text files use the existing encrypted chunked attachment store; a dedicated full-screen plain-text viewer reads bounded 64 KiB windows with UTF-8 boundary handling and never interprets HTML, JS or CSS. Native download remains independent of preview. Six locale labels and palette tokens are provided. The actual Chat model SSE fixture now creates, writes, appends, validates, commits and exports a Text artifact, then checks a native HTML-named attachment containing a multibyte boundary and literal script markup, bounded viewing, absence of script execution, byte-identical native download and persistence after reload. Local Chromium artifact Chat suite (including existing Markdown/PDF flows) exited successfully; targeted Text and MCP gateway Node tests passed 21/21. No live model/provider, actual remote production MCP, physical mobile or cloud load test was performed.

## R16–R20 — staged authority and real request-count improvements

CI for 2d2269b (run 51317827155) completed with Verify and Chromium both successful. The new revision must independently pass CI.

* R16: existing owner/claimed-MCP native WPS merge preparation now uses the same bounded interval compactor as Text settlements, translating Unicode-safe edit boundaries to UTF-8 offsets in one pass. Two disjoint edits merge; ambiguous overlap, different edits to one surrogate pair and malformed UTF-8 fail closed. Settlement validation now rejects other artifacts, changed operation-ID reuse, missing/invalid content references and mismatched (including future) fences. Native publication still uses the existing verified Stream manifest, RWXD, command/consent, mount identity, session and external version CAS. Existing real Chromium native merge and Node owner/MCP merge regressions passed. This improves the actual mounted-file path, but **not** a new multi-Agent Artifact-room transaction authority; automatic aggregation of parallel Artifact drafts remains open and internal writable runtime remains disabled.
* R17/R20: staging-only owner runtime store's renewal is now a single SQL statement under the original advisory lock, matching current actor/tree/task/agent/generation/fence, RUNNING state, unexpired lease and tree deadline by DB clock, then the existing atomic CAS/receipt function. Internal scheduler calls this port; memory fixtures retain old fallback. Neither the full snapshot nor context crosses the Worker/SQL boundary for renewal. Local PostgreSQL-engine fixture held 256 KiB metadata; full commit argument JSON 262,670 bytes versus renewal 194 bytes (~1,354× fewer argument bytes), one query, receipt replay, stale/future/expired scope and tenant isolation checked. The JSONB row still updates; this is not a storage-level lease table or a claim of lower Neon storage I/O. The production READ_ONLY route is unchanged in its lease renewal authority. Both actual runtime store paths now reject inline artifact/workspace bodies before serialization/encryption; model context remains a separate bounded domain. General Delta/compaction and cloud metrics remain unverified.
* R18: the staging outbox's default drainBatched now actually executes one bounded recursive SQL statement with existing 013 claim/finish functions, not an injected fake batch adapter. It stops on empty/stale and respects same-tree revision ordering, actor isolation, lease and existing atomic receiver. A batch transaction failure rolls back all its claims and inbox writes; unknown response cannot redeliver an already durable inbox event. Explicit adapter path accepts only bounded unique claims and complete valid receipts; standalone legacy drain remains available. No schema change or new grants necessary. In the local PostgreSQL engine (PGlite) test 32 successive events in a single tree were delivered in 1 SQL round trip (legacy 64 calls for the same 32-event limit), zero duplicate inbox entries after lost response, second-event trigger failure rolled back whole batch, retry delivered both, other actor untouched. These are actual local DB operations, not Neon CU-hours or separate-connection performance. PostgreSQL 16 multi-connection CI runs the same fixture.
* R19: the browser Agent uses MainCore scheduling limits and a short account-scoped Web Lock solely during the bounded claim request. Shared idle/failure cooldown prevents each same-origin tab from independently polling; successful claim clears cooldown for immediate refill, offline delays, online/new authorization wakes, no browser-lifetime leader lock. No security/heartbeat check was removed, and browsers without Web Locks retain the previous independent behavior. Real Chromium four-tab test observed one initial request, zero additional requests during shared idle cooldown, later retry, active refill, failure backoff and different account isolation. Node Agent parallel execution and validation retry pass. External MCP client adherence is not enforceable by server hint; real Worker/Neon request/latency/cost instrumentation remains open.

Latest targeted Node tests: Text/native merge/Agent bridge 27 passed; broader internal runtime/profile and native/Text 37 passed, 2 explicitly skipped DB cases subsequently exercised separately with local PGlite owner renewal; standalone PostgreSQL multi-connection suite is CI-only here. Local Chromium claim and native merge/OAuth previous scope tests exited successfully. No production changes or SQL migration; rollback is a source commit revert with no schema state change. Full G-D and G-E gates remain open.

## R05 local browser baseline on df38277

Reproduce with `python scripts/build.py` then `python tests/text_storage_benchmark.py` (optional CHROMIUM_EXECUTABLE); each size runs actual authorized CLI against encrypted IndexedDB with distinct synthetic 64 KiB blocks, two full writes, five 4 KiB range reads and five inspect calls. Percentiles are nearest-rank; n=2/5 means p95=p99=max and does not estimate production tail latency. Observed JS heap samples are not renderer/process peak memory. Run on the same local browser environment as prior 96-document fixture. Baseline results (ms):

| Bytes | write p50 / p95=p99 | range p50 / p95=p99 | inspect p50 / p95=p99 | max chunks read by range |
|---:|---:|---:|---:|---:|
| 1024 | 22.6 / 27.2 | 12.8 / 16.0 | 13.4 / 30.8 | 0 |
| 65536 | 48.5 / 52.6 | 9.3 / 30.6 | 11.3 / 25.5 | 0 |
| 1048576 | 767.1 / 808.6 | 41.3 / 75.6 | 8.5 / 16.9 | 2 |
| 4194304 | 1994.1 / 2465.0 | 69.2 / 246.0 | 14.0 / 84.9 | 2 |
| 8388608 | 3183.9 / 3853.8 | 45.6 / 109.4 | 30.6 / 39.0 | 2 |
| 16777216 | 5562.5 / 9630.9 | 76.4 / 123.7 | 23.3 / 57.2 | 2 |

All cases read exactly one document body per operation; inspect read zero independent content chunks. 16 MiB range read 218,575 ciphertext bytes maximum including catalog/manifest, inspect 87,471, full replacement read 16,820,745 and wrote 16,851,269 ciphertext bytes maximum. Full replacement's observed JS heap was 186,899,219 bytes; high transient cost merits eliminating Base64 intermediate copies, not raising device limits. Hash CPU instrumentation, browser process peak, physical phone, Worker CPU, Neon CU-hours, egress: NOT_MEASURED. The existing pure-engine benchmark now includes 4 MiB; its Free Plan model is illustrative assumptions only, not measured cloud quota or current plan pricing.

## Native-byte scoped optimization and real OAuth/MCP browser acceptance

The scoped storage adapter now explicitly advertises native transient chunks. Text engine accepts Uint8Array directly (no base64 re-encode/decode when moving between the encrypted Chunk Store and scoped command). New chunks remain bytes during the command and are sealed separately; persisted document still contains only hash references. The compatibility whole-room reader and rollback deliberately retain the original JSON-safe base64 form; old stored data needs no migration or schema bump. Actual Chromium scoped regression checks a native Uint8Array range, then exact legacy JSON rollback/remigration, shared refs, bounded append, persistent corruption rejection and no-op. Targeted Text/MD Node suite passed 35/35.

Re-running the identical browser benchmark with the modified assets produced the following descriptive numbers (different concurrent runner load; n=2 writes, n=5 other calls):

| Bytes | write p50 / p95=p99 (ms) | range p50 / p95=p99 (ms) | inspect p50 / p95=p99 (ms) |
|---:|---:|---:|---:|
| 1024 | 65.5 / 96.0 | 23.2 / 44.4 | 14.4 / 90.5 |
| 65536 | 88.3 / 101.8 | 17.4 / 52.4 | 25.3 / 37.7 |
| 1048576 | 204.2 / 251.0 | 66.6 / 98.5 | 19.0 / 66.8 |
| 4194304 | 945.5 / 1296.5 | 37.0 / 57.1 | 16.6 / 30.2 |
| 8388608 | 1590.2 / 3759.6 | 108.9 / 183.1 | 147.9 / 254.6 |
| 16777216 | 3767.7 / 5167.4 | 22.2 / 33.7 | 15.7 / 34.2 |

16 MiB observed JS heap during writes: 148,322,559 bytes vs 186,899,219 on the previous run; ciphertext I/O unchanged and bounded range still at most 2 chunks. Smaller results vary and some regress in wall time; do not claim uniform CPU/FPS improvement or a real device memory ceiling. Benchmark now runs in Chromium CI for correctness/resource bounds; descriptive timings are not a flaky hardware-dependent pass threshold. Whole 16 MiB write still has substantial allocation; further incremental patch/storage and export peak instrumentation remain open.

R13 actual local OAuth/PKCE consent fixture now uses the sole MCP `wps` tool, real HTTPS route, task queue, browser claim and approvals, real Chat room discovery, Text create/write/validate/commit/export, encrypted IndexedDB and native file viewer/download; it also checks another independently authorized OAuth session cannot mutate the draft and a wrong room is rejected. The test respects returned adaptive `poll_after_ms`. Captured file's SHA-256 and downloaded native bytes equal input. This is a real local browser/HTTP integration using disposable fixture authentication and storage, not an external production MCP client, production provider, or large mounted Stream/resume validation.

## CI regression: permission initializer race

Run 51319924415 (df38277) Verify passed but Chromium failed at `artifact_chat_ui.py:219`, PDF create returned ARTIFACT_DENIED after closing the second tab. The production shell's `openModule()` returned immediately for a second caller when `permissionLoading` was true, therefore concurrent focus/OAuth recovery could deny a valid Artifact/WPS call before the shared permission module was ready. A deterministic Chromium regression holds the permission-host module response while issuing a real PDF template request from Chat: before the fix the request returned ARTIFACT_DENIED while the import was still held. This is the same failure envelope as CI.

Fix: use one in-flight initialization promise, awaited by every consumer; bind initialization and the installed executor to the initiating account and permission epoch, dispose stale attachments, preserve current route and all existing authorization/session/room checks, retry on subsequent initialization after failure. The held-import scenario now waits, registers the actual template and the full local Artifact Chat suite (Markdown, PDF, Text, cross-room isolation and native download) exits successfully. No assertion was skipped or weakened. Verify on ca9a9a0 was green; the latest head must independently pass both workflows. No database changes.
