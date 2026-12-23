# PR #104 — Minimal sufficient implementation checkpoints

Baseline: `680b746b39b48143872c75dbd2d88c20f533911a` (CI run [51324495280](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/51324495280), success). Main comparison: `189534f967840fd025fb08fafbd94ef80a2e1c29`.

## PR-01 — source reachability and baseline

Scope: all tracked JS/HTML/CSS/Python/YAML source and test files searched for exact identifiers. Every declared export in changed JS modules is included (including unchanged public exports, conservative superset). References are lexical evidence, not proof of execution: same-name symbols, dynamic imports, property methods and recursive helper chains require manual review. No deletion based on absence of a match.

Production LOC here means physical lines (including comments/blank lines) and UTF-8 bytes in tracked modules/, ui/, backend/src/, scripts/ JavaScript/CSS/HTML/Python; excludes vendor/ and tests. Benchmark scripts under scripts/ are included in these counts; they are verification tooling, not runtime authority.

| tree | files | physical LOC | bytes |
|---|---:|---:|---:|
| `189534f` | 135 | 17,780 | 1,489,338 |
| `680b746` | 145 | 20,505 | 1,630,430 |

| Export module | Symbol | Reference class | Source files | Test / benchmark files |
|---|---|---|---|---|
| `backend/src/agent.mjs` | `verifyClaimedCollab` | source reference | backend/src/plugins/collab-api.mjs | — |
| `backend/src/agent.mjs` | `taskLog` | unresolved / local API | — | — |
| `backend/src/agent.mjs` | `adaptivePollIntervalMs` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `backend/src/agent.mjs` | `agentRoute` | source reference | backend/src/index.mjs | backend/test/collab-activation.test.mjs, backend/test/mcp-oauth.test.mjs |
| `backend/src/artifact-assets.mjs` | `ARTIFACT_ASSET_PATHS` | source reference | backend/src/index.mjs | tests/fixtures/oauth-ui.mjs |
| `backend/src/collab-outbox.mjs` | `createCollabOutbox` | test/benchmark only | — | backend/test/collab-authority.test.mjs, backend/test/text-plugin.test.mjs |
| `backend/src/collab-runtime-store.mjs` | `createRuntimeStore` | source reference | backend/src/collab-host.mjs | backend/test/collab-internal-runtime.test.mjs |
| `backend/src/collab-runtime-store.mjs` | `createSessionRuntimeStore` | source reference | backend/src/google-store.mjs | backend/test/collab-activation.test.mjs, backend/test/v42-profile-runtime.test.mjs |
| `backend/src/collab-runtime.mjs` | `createCollabRuntime` | source reference | backend/src/collab-host.mjs | backend/test/collab-internal-runtime.test.mjs, backend/test/v42-durable-runtime.test.mjs |
| `backend/src/index.mjs` | `makeWorker` | test/benchmark only | — | backend/test/database-admin.test.mjs, backend/test/google.test.mjs, tests/fixtures/live-artifact-worker.mjs, tests/fixtures/oauth-ui.mjs |
| `backend/src/plugins/chat-api.mjs` | `chatRoute` | source reference | backend/src/index.mjs, backend/src/plugins/collab-api.mjs | backend/test/ai-profile.test.mjs, backend/test/chat.test.mjs |
| `modules/artifact/cli.mjs` | `artifactCliRegistry` | source reference | modules/command-core/registry.mjs | backend/test/artifact-cli.test.mjs, backend/test/text-plugin.test.mjs |
| `modules/artifact/cli.mjs` | `MAX_ARTIFACT_COMMAND_CHARS` | unresolved / local API | — | — |
| `modules/artifact/cli.mjs` | `parseArtifactCommand` | source reference | backend/src/plugins/chat-api.mjs, modules/command-core/index.mjs, ui/permission-host.mjs | backend/test/artifact-cli.test.mjs, backend/test/text-plugin.test.mjs |
| `modules/artifact/cli.mjs` | `mcpArtifactCatalog` | source reference | modules/command-core/index.mjs | — |
| `modules/artifact/cli.mjs` | `createArtifactCli` | source reference | modules/chat/artifact-host.mjs | backend/test/ai-profile.test.mjs, backend/test/artifact-cli.test.mjs, backend/test/chat.test.mjs, backend/test/text-plugin.test.mjs, backend/test/v42-mcp-crud.test.mjs, tests/artifact_scoped_storage_ui.py, tests/text_storage_benchmark.py |
| `modules/artifact/lifecycle.mjs` | `ARTIFACT_SCHEMA_LEGACY` | unresolved / local API | — | — |
| `modules/artifact/lifecycle.mjs` | `ARTIFACT_SCHEMA_DOC_SCOPED` | unresolved / local API | — | — |
| `modules/artifact/lifecycle.mjs` | `evaluateValidation` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/lifecycle.mjs` | `verifyCasGuards` | source reference | modules/artifact/text.mjs | — |
| `modules/artifact/lifecycle.mjs` | `buildChangeRecord` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/lifecycle.mjs` | `checkSchemaCompatibility` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/lifecycle.mjs` | `migrateArtifactState` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/lifecycle.mjs` | `rollbackArtifactState` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/lifecycle.mjs` | `createDocumentScopedStore` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/markdown.mjs` | `MAX_MARKDOWN_BYTES` | source reference | modules/artifact/cli.mjs | backend/test/artifact-cli.test.mjs |
| `modules/artifact/markdown.mjs` | `artifactError` | source reference | modules/artifact/cli.mjs, modules/artifact/pdf.mjs, modules/artifact/references.mjs, modules/artifact/templates.mjs, modules/chat/panel.html | — |
| `modules/artifact/markdown.mjs` | `artifactDigest` | source reference | modules/artifact/cli.mjs, modules/artifact/pdf.mjs, modules/artifact/templates.mjs, modules/chat/panel.html | tests/artifact_scoped_storage_ui.py |
| `modules/artifact/markdown.mjs` | `markdownArtifactPlugin` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/markdown.mjs` | `artifactMetadata` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/pdf.mjs` | `pdfUsage` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/pdf.mjs` | `pdfArtifactPlugin` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/registry.mjs` | `ARTIFACT_NODES` | source reference | modules/artifact/markdown.mjs | — |
| `modules/artifact/registry.mjs` | `ARTIFACT_COMMANDS` | source reference | modules/artifact/markdown.mjs | tests/artifact_command_ui.py |
| `modules/artifact/registry.mjs` | `PDF_NODES` | source reference | modules/artifact/pdf.mjs | — |
| `modules/artifact/registry.mjs` | `PDF_COMMANDS` | source reference | modules/artifact/pdf.mjs | — |
| `modules/artifact/registry.mjs` | `TEMPLATE_NODES` | source reference | modules/artifact/templates.mjs | — |
| `modules/artifact/registry.mjs` | `TEMPLATE_COMMANDS` | source reference | modules/artifact/templates.mjs | — |
| `modules/artifact/registry.mjs` | `REFERENCE_NODES` | source reference | modules/artifact/references.mjs | — |
| `modules/artifact/registry.mjs` | `REFERENCE_COMMANDS` | source reference | modules/artifact/references.mjs | — |
| `modules/artifact/registry.mjs` | `TEXT_NODES` | source reference | modules/artifact/text.mjs | — |
| `modules/artifact/registry.mjs` | `TEXT_COMMANDS` | source reference | modules/artifact/text.mjs | tests/artifact_command_ui.py |
| `modules/artifact/registry.mjs` | `createCliRegistry` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/text-collab.mjs` | `verifyLeaseFence` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-collab.mjs` | `renewLeaseLightweight` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-collab.mjs` | `createTextSettlement` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-collab.mjs` | `compactTextRanges` | source reference | modules/collab/native-merge.mjs | — |
| `modules/artifact/text-collab.mjs` | `compactSettlements` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-collab.mjs` | `assertRuntimeReferencePayload` | source reference | backend/src/collab-runtime-store.mjs | — |
| `modules/artifact/text-collab.mjs` | `buildBoundedRuntimeSnapshot` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `DEFAULT_MIME_MAP` | unresolved / local API | — | — |
| `modules/artifact/text-engine.mjs` | `createTextFormatRegistry` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `defaultTextFormats` | source reference | modules/artifact/text.mjs, modules/chat/artifact-host.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `extensionOf` | source reference | modules/artifact/text.mjs | — |
| `modules/artifact/text-engine.mjs` | `validateTextFilename` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `isValidTextAttachment` | source reference | modules/chat/artifact-host.mjs | — |
| `modules/artifact/text-engine.mjs` | `encodeValidUtf8` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `selectStorageMode` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `sha256Hex` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs, scripts/text-plugin-benchmark.mjs |
| `modules/artifact/text-engine.mjs` | `computeFullStreamSha256` | unresolved / local API | — | — |
| `modules/artifact/text-engine.mjs` | `sliceUtf8Bytes` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `buildChunkManifest` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs, scripts/text-plugin-benchmark.mjs |
| `modules/artifact/text-engine.mjs` | `appendToManifest` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs, scripts/text-plugin-benchmark.mjs |
| `modules/artifact/text-engine.mjs` | `reconstructFromManifest` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `verifiedManifestBlob` | source reference | modules/artifact/text.mjs | — |
| `modules/artifact/text-engine.mjs` | `verifyAndSealManifest` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs, scripts/text-plugin-benchmark.mjs |
| `modules/artifact/text-engine.mjs` | `readManifestRange` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `patchManifestBytes` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `collectUnreferencedChunks` | source reference | modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `transpileToAttachmentModel` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-engine.mjs` | `createPluginLifecycleController` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-linker.mjs` | `createTextPluginLinker` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `createLocatedError` | source reference | modules/artifact/lifecycle.mjs, modules/artifact/text-collab.mjs, modules/artifact/text-engine.mjs, modules/artifact/text-linker.mjs, modules/artifact/text.mjs | — |
| `modules/artifact/text-security.mjs` | `redactLogAttributes` | unresolved / local API | — | — |
| `modules/artifact/text-security.mjs` | `createStructuredLogEvent` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `createLogTransmitter` | source reference | modules/artifact/text-linker.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `RWXDA_BITS` | unresolved / local API | — | — |
| `modules/artifact/text-security.mjs` | `parseRwxda` | unresolved / local API | — | — |
| `modules/artifact/text-security.mjs` | `formatRwxda` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `evaluateRwxda` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `inspectTextSecurity` | source reference | modules/artifact/text-engine.mjs, modules/artifact/text.mjs | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `deriveTextAeadKey` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `sealTextEnvelope` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text-security.mjs` | `openTextEnvelope` | test/benchmark only | — | backend/test/text-plugin.test.mjs |
| `modules/artifact/text.mjs` | `textMetadata` | source reference | modules/artifact/cli.mjs | — |
| `modules/artifact/text.mjs` | `textArtifactPlugin` | source reference | modules/artifact/cli.mjs | — |
| `modules/chat/artifact-host.mjs` | `isMarkdownFile` | source reference | modules/chat/panel.html, modules/chat/storage.mjs | backend/test/text-plugin.test.mjs |
| `modules/chat/artifact-host.mjs` | `isTextFile` | source reference | modules/chat/panel.html, modules/chat/storage.mjs | backend/test/text-plugin.test.mjs |
| `modules/chat/artifact-host.mjs` | `textMimeFor` | source reference | modules/chat/storage.mjs | backend/test/text-plugin.test.mjs |
| `modules/chat/artifact-host.mjs` | `markdownText` | source reference | modules/chat/panel.html | backend/test/ai-profile.test.mjs |
| `modules/chat/artifact-host.mjs` | `createChatArtifacts` | source reference | modules/chat/panel.html | — |
| `modules/chat/linker.mjs` | `createChatLinker` | source reference | modules/chat/panel.html | backend/test/ai-profile.test.mjs, backend/test/chat.test.mjs |
| `modules/chat/storage.mjs` | `MESSAGE_PAGE` | unresolved / local API | — | — |
| `modules/chat/storage.mjs` | `isMindMapRoom` | source reference | modules/chat/panel.html | — |
| `modules/chat/storage.mjs` | `openChatStore` | source reference | modules/chat/panel.html, modules/mind-map-note/cli.mjs, ui/workspace.js | tests/artifact_scoped_storage_ui.py, tests/chat_loading_stress_ui.py, tests/chat_multitab.py, tests/chat_paging_ui.py, tests/chat_stream_ui.py, tests/history_ui.py, tests/mindmap_backup_ui.py, tests/mindmap_recycle_ui.py, tests/mindmap_v1_ui.py, tests/pdf_index_storage_ui.py, tests/pdf_stage_resume_ui.py, tests/pdf_viewer_ui.py, tests/text_storage_benchmark.py |
| `modules/chat/text-viewer.mjs` | `textWindow` | unresolved / local API | — | — |
| `modules/chat/text-viewer.mjs` | `createTextViewer` | source reference | modules/chat/panel.html | — |
| `modules/collab/native-merge.mjs` | `NATIVE_MERGE_ENABLED` | source reference | modules/command-core/index.mjs | — |
| `modules/collab/native-merge.mjs` | `mergeText` | test/benchmark only | — | backend/test/collab-native-merge.test.mjs |
| `modules/collab/native-merge.mjs` | `prepareTextMerge` | source reference | modules/wps/index.mjs | — |
| `modules/command-core/index.mjs` | `createCommandCore` | source reference | ui/permission-host.mjs | backend/test/artifact-policy.test.mjs, backend/test/collab-activation.test.mjs, backend/test/collab-factor.test.mjs, backend/test/collab-native-merge.test.mjs, backend/test/command-core-concurrency.test.mjs, backend/test/v42-mcp-crud.test.mjs, backend/test/v42-profile-runtime.test.mjs, backend/test/wps.test.mjs, tests/artifact_command_ui.py, tests/collab_native_merge_ui.py, tests/mindmap_v1_ui.py, tests/oauth_ui.py |
| `modules/core/ai-main-core.mjs` | `PROFILE_VERSION` | source reference | backend/src/core/main-core.mjs, backend/src/plugins/chat-api.mjs, backend/src/plugins/collab-api.mjs, modules/chat/panel.html, modules/core/ai-profile.mjs | backend/test/ai-profile.test.mjs, backend/test/chat.test.mjs |
| `modules/core/ai-main-core.mjs` | `PROFILE_LEVELS` | source reference | backend/src/collab-readonly.mjs, backend/src/core/main-core.mjs, modules/artifact/pdf-quality.mjs, modules/chat/panel.html, modules/core/ai-profile.mjs | backend/test/ai-profile.test.mjs, backend/test/v42-profile-runtime.test.mjs |
| `modules/core/ai-main-core.mjs` | `DEFAULT_PROFILE` | source reference | backend/src/collab-readonly.mjs, backend/src/core/main-core.mjs, backend/src/plugins/chat-api.mjs, backend/src/plugins/collab-api.mjs, modules/chat/panel.html, modules/core/ai-profile.mjs | — |
| `modules/core/ai-main-core.mjs` | `MODEL_MODES` | source reference | backend/src/core/main-core.mjs, backend/src/plugins/chat-api.mjs, modules/chat/panel.html, modules/core/ai-profile.mjs | — |
| `modules/core/ai-main-core.mjs` | `STORAGE_POLICY` | source reference | modules/chat/artifact-host.mjs, modules/chat/panel.html, modules/chat/pdf-viewer.mjs, modules/chat/storage.mjs, modules/core/resource-policy-linker.mjs, modules/mind-map-note/backup-data.mjs, modules/mind-map-note/canvas.mjs, modules/mind-map-note/graph.mjs | — |
| `modules/core/ai-main-core.mjs` | `RENDER_POLICY` | source reference | modules/artifact/pdf.mjs, modules/chat/artifact-host.mjs, modules/chat/document-index.mjs, modules/chat/markdown-math-layout.mjs, modules/chat/markdown-viewer.mjs, modules/chat/panel.html, modules/chat/pdf-analysis.mjs, modules/chat/pdf-memory.mjs, modules/chat/pdf-viewer.mjs, modules/chat/storage.mjs, modules/core/resource-policy-linker.mjs | tests/pdf_index_storage_ui.py |
| `modules/core/ai-main-core.mjs` | `CHAT_LOADING_POLICY` | source reference | modules/chat/panel.html, modules/chat/storage.mjs, modules/chat/thumbnail-worker.mjs | — |
| `modules/core/ai-main-core.mjs` | `NOTE_BACKUP_POLICY` | source reference | modules/chat/storage.mjs, modules/mind-map-note/backup-data.mjs, modules/mind-map-note/backup-format.mjs, modules/mind-map-note/backup-store.mjs | — |
| `modules/core/ai-main-core.mjs` | `MINDMAP_POLICY` | source reference | modules/mind-map-note/backup-data.mjs, modules/mind-map-note/graph.mjs | — |
| `modules/core/ai-main-core.mjs` | `NOTE_LOADING_POLICY` | source reference | modules/mind-map-note/loading.mjs | — |
| `modules/core/ai-main-core.mjs` | `RECYCLE_LOADING_POLICY` | source reference | modules/mind-map-note/recycle-ui.mjs | — |
| `modules/core/ai-main-core.mjs` | `CHAT_REPLICA_POLICY` | source reference | modules/chat/panel.html, modules/chat/room-replica.mjs, modules/chat/storage.mjs | backend/test/chat-room-replica.test.mjs |
| `modules/core/ai-main-core.mjs` | `TRANSFER_POLICY` | source reference | backend/src/collab-workspace.mjs, modules/chat/document-index.mjs, modules/chat/storage.mjs, modules/collab/native-merge.mjs, modules/core/resource-policy-linker.mjs, modules/md/document.mjs, modules/md/write-journal.mjs, modules/stream/core.mjs, modules/stream/session.mjs, modules/wps/index.mjs | tests/pdf_stage_resume_ui.py |
| `modules/core/ai-main-core.mjs` | `CHAT_POLICY` | source reference | backend/src/core/main-core.mjs, backend/src/google-store.mjs, backend/src/plugins/chat-api.mjs, backend/src/plugins/collab-api.mjs, modules/artifact/cli.mjs, modules/artifact/markdown.mjs, modules/artifact/pdf.mjs, modules/artifact/text.mjs, modules/chat/ai-chat-interface/task.mjs, modules/chat/artifact-host.mjs, modules/chat/linker.mjs, modules/chat/panel.html, modules/chat/stream-checkpoint.mjs, modules/chat/wps-linker.mjs, modules/core/ai-profile.mjs | backend/test/ai-profile.test.mjs, backend/test/artifact-cli.test.mjs, tests/fixtures/live-artifact-worker.mjs |
| `modules/core/ai-main-core.mjs` | `PROFILE_PARAMETERS` | source reference | backend/src/core/main-core.mjs, modules/core/ai-profile.mjs | backend/test/ai-profile.test.mjs |
| `modules/core/ai-main-core.mjs` | `PROFILE_ERRORS` | source reference | backend/src/plugins/chat-api.mjs, modules/chat/linker.mjs, modules/core/ai-profile.mjs, modules/core/resource-policy-linker.mjs | — |
| `modules/core/ai-main-core.mjs` | `INTERACTION_POLICY` | source reference | modules/chat/modal-interaction.mjs, modules/chat/panel.html, modules/mind-map-note/canvas.mjs | — |
| `modules/core/ai-main-core.mjs` | `PDF_COMPILER_POLICY` | source reference | modules/artifact/pdf-worker.mjs, modules/chat/pdf-render.mjs | — |
| `modules/core/ai-main-core.mjs` | `PDF_VISION_POLICY` | source reference | backend/src/plugins/chat-api.mjs, modules/artifact/cli.mjs, modules/chat/linker.mjs, modules/chat/pdf-review-page.mjs | — |
| `modules/core/ai-main-core.mjs` | `PDF_QUALITY_POLICY` | source reference | modules/artifact/cli.mjs, modules/artifact/pdf-quality.mjs, modules/chat/pdf-review-page.mjs | — |
| `modules/core/ai-main-core.mjs` | `PDF_TEMPLATE_POLICY` | source reference | modules/artifact/templates.mjs | — |
| `modules/core/ai-main-core.mjs` | `PDF_AUDIT_POLICY` | source reference | modules/artifact/cli.mjs | — |
| `modules/core/ai-main-core.mjs` | `COLLAB_FACTOR` | source reference | backend/src/collab-authority.mjs, backend/src/collab-leases.mjs, backend/src/collab-runtime-store.mjs, modules/artifact/text-collab.mjs, modules/collab/factor.mjs | backend/test/collab-domain.test.mjs, backend/test/collab-factor.test.mjs, backend/test/collab-internal-runtime.test.mjs |
| `modules/core/ai-main-core.mjs` | `COLLAB_PROFILE_FACTORS` | source reference | modules/collab/factor.mjs | backend/test/v42-profile-runtime.test.mjs |
| `modules/core/ai-main-core.mjs` | `DIAGRAM_POLICY` | source reference | modules/chat/markdown-parser/diagram.mjs, modules/chat/markdown-parser/svg.mjs | — |
| `modules/core/ai-main-core.mjs` | `COLLAB_AUTHORITY_POLICY` | source reference | backend/src/collab-authority.mjs | backend/test/collab-authority.test.mjs |
| `modules/core/ai-main-core.mjs` | `COLLAB_CERTIFICATE_POLICY` | source reference | backend/src/collab-certificates.mjs | — |
| `modules/core/ai-main-core.mjs` | `COLLAB_AUDIT_POLICY` | source reference | backend/src/collab-audit.mjs | — |
| `modules/core/ai-main-core.mjs` | `AGENT_CLAIM_POLICY` | source reference | ui/agent-bridge.mjs | — |
| `modules/core/ai-main-core.mjs` | `TEXT_PLUGIN_POLICY` | source reference | backend/src/agent.mjs, backend/src/collab-outbox.mjs, backend/src/collab-runtime-store.mjs, modules/artifact/lifecycle.mjs, modules/artifact/text-collab.mjs, modules/artifact/text-engine.mjs, modules/artifact/text-security.mjs, modules/artifact/text.mjs, modules/chat/storage.mjs, modules/chat/text-viewer.mjs | backend/test/text-plugin.test.mjs, scripts/text-plugin-benchmark.mjs |
| `modules/core/ai-main-core.mjs` | `PLUGIN_LOGGING_POLICY` | source reference | modules/artifact/text-security.mjs | — |
| `ui/agent-bridge.mjs` | `claimDelayMs` | test/benchmark only | — | tests/agent_claim_ui.py |
| `ui/agent-bridge.mjs` | `createClaimCoordinator` | test/benchmark only | — | tests/agent_claim_ui.py |
| `ui/agent-bridge.mjs` | `createAgentBridge` | source reference | ui/permission-host.mjs | backend/test/agent-bridge.test.mjs, backend/test/agent-parallel.test.mjs |

Enumerated 135 named exports in changed source modules. Review explicit module paths and dynamic routes as well as symbols before changing any API.

### Manual authority / dynamic path checks

- Browser Chat: workspace frame → chat/linker → artifact-host → createArtifactCli → artifactCliRegistry → textArtifactPlugin. Existing command registry consumes TEXT_NODES/TEXT_COMMANDS; WPS and MCP use the same gateway and scope checks; registered plugin objects invoke execute indirectly. Text Viewer is loaded through the Chat panel and attachment host, not a public raw HTML renderer.
- Scoped storage: openChatStore → artifactStore(room) → openScoped(target), actor/room/document AEAD, catalog Generation CAS, atomic docs/chunks/receipt. The memory store in lifecycle.mjs has a distinct index/docsById/chunks shape; no tracked executable caller beyond the unit fixture for createDocumentScopedStore. Compatibility behavior remains protected until PR-05.
- createTextPluginLinker: no tracked instantiation beyond the unit fixture; logging functions it invokes are transitively referenced through that fixture. The real Chat Linker and command gateway remain authoritative. Browser asset allowlist/build exposure alone does not establish runtime reachability.
- deriveTextAeadKey, sealTextEnvelope, openTextEnvelope and evaluateRwxda: external named calls in tests, not the actual IndexedDB or command authorization path. Do not delete or merge security contracts before PR-07 tests reconcile AAD, key version, revocation and effective command policy.
- compactTextRanges is called by native-merge.mjs; assertRuntimeReferencePayload is enforced at both real owner/session runtime store ports. verifyLeaseFence, renewLeaseLightweight, createTextSettlement, compactSettlements, buildBoundedRuntimeSnapshot have test/helper references, not an integrated authoritative Artifact-room submission path. Staged runtime and native WPS merge remain separate. Preserve actual fencing and CAS.
- drainBatched: returned method rather than named module export; all tracked calls currently in backend tests. The SQL branch was exercised in PostgreSQL-compatible local engine and actual PostgreSQL CI, but neither it nor the optional adapter is a production scheduler. No runtime enablement in this work.
- Dynamic imports/asset exposure: backend/src/artifact-assets.mjs, scripts/build.py, modules/chat/panel.html, tests/fixtures/oauth-ui.mjs; keep explicit allowlists unless corresponding actual callers, tests, docs and compatibility assets have been reviewed.

### Existing reproducible real-path gates

- CI baseline 680b746 completed successfully (Verify + Chromium). Prior detailed results and data-model rollback restrictions in TEXT-PLUGIN-PR104-REMEDIATION.md.
- `node --test backend/test/text-plugin.test.mjs backend/test/artifact-cli.test.mjs backend/test/artifact-policy.test.mjs backend/test/collab-native-merge.test.mjs` (requires backend npm ci).
- `python scripts/build.py && python tests/artifact_scoped_storage_ui.py && python tests/text_storage_benchmark.py`: encrypted IndexedDB body/chunk I/O, migration and actual CLI p50/p95; 1 KiB–16 MiB. Measured heap snapshots are not true process peak.
- `python tests/artifact_command_ui.py && python tests/artifact_chat_ui.py && python tests/oauth_ui.py`: Web registry, actual browser Chat, sole MCP WPS tool via local HTTPS OAuth, native attachment bytes, deny/room isolation.
- `O2_TEST_PG_URL=... npm --prefix backend test`: disposable local PostgreSQL only; no production Neon. Existing engine fixture supports O2_TEST_PGLITE_MODULE. Outbox/renewal metrics previously recorded in remediation document (no cloud cost extrapolation).
- Real production Worker/Neon requests, provider model, physical device, true browser process memory peak: **NOT_MEASURED**. Current baseline run results appended below after execution.

## Gate status

| Checkpoint | Status |
|---|---|
| 01 | Committed as 31fd23a; local acceptance passed; new-head CI pending |
| 02 | Local implementation and regression complete; CI pending |
| 03–10 | Pending sequential implementation/acceptance |

### PR-01 baseline results (2026-12-23, before production changes)

- Node: baseline targeted run 49/50 passed; AEAD tamper test sometimes replaced an already-zero ciphertext suffix with the same bytes, so no tamper actually occurred. Changed fixture to always flip the first hex nibble; unchanged decrypt rejection assertion. Added direct→chunk→stream mutation/commit/history test and verified it against the original production code before refactoring. Targeted rerun 51/51 passed, zero skips. Build passed.
- Actual encrypted IndexedDB browser benchmark with Chromium 158 serverless binary, 6 sizes from 1 KiB through 16 MiB; no live account or cloud traffic. Two writes and five range/inspect samples per size; sample p95 is maximum, not a production tail estimate.

| bytes | write p50/p95 ms | range p50/p95 ms | inspect p50/p95 ms | max write read/write chunks | max range chunks | max write observed JS heap bytes |
|---:|---:|---:|---:|---:|---:|---:|
| 1,024 | 46.9/68.0 | 70.7/102.7 | 42.9/76.1 | 0/0 | 0 | 2,548,637 |
| 65,536 | 235.6/241.9 | 25.0/30.2 | 12.9/54.0 | 0/0 | 0 | 4,240,141 |
| 1,048,576 | 240.4/388.6 | 27.8/58.2 | 8.8/25.7 | 15/16 | 2 | 21,840,087 |
| 4,194,304 | 442.7/906.0 | 29.7/52.3 | 10.6/19.8 | 63/64 | 2 | 85,302,782 |
| 8,388,608 | 1833.6/2681.8 | 31.9/45.8 | 16.0/20.4 | 127/128 | 2 | 107,232,284 |
| 16,777,216 | 3071.0/5019.7 | 37.7/50.4 | 12.4/46.9 | 255/256 | 2 | 150,168,869 |

All sizes: one document body read per operation, inspect zero chunks, range at most two chunks. Gate A baseline complete for local/CI evidence. Production peak memory and cloud requests remain explicitly unmeasured; no production changes. PR-01 changed no production code; rollback is test/document-only revert.

## PR-02 — Draft state consolidation

- Base: `31fd23a` ([PR #104](https://github.com/xcxc84584-prog/Cluster-New-o2/pull/104)). Production change restricted to `modules/artifact/text.mjs`, 545 → 531 physical lines (−14), 23,091 → 23,061 bytes (−30). Whole counted code: 20,505 → 20,491 lines. Three independent revision/state/validation invalidation blocks now use one pure `draftMutation` helper; `finishDraftMutation` still owns budget/GC/save. Append remains incremental, Patch retains range/UTF-8 and CoW, Write retains full scan; no CLI, storage, permission, schema or dependency changes.
- Existing and new 51/51 targeted Node tests passed before and after, including real CLI direct 64 KiB → chunk → >8 MiB Stream, repeated patch, validation invalidation, security stale metadata, commit history/GC and exact original UTF-8. Build and actual Chromium scoped storage test passed both runs. 96-doc fixture: ciphertext read/write exactly 73,753 / 35,716 bytes both runs; one doc read/write; range one chunk read, append one tail read/write; corruption persistence, rollback, shared GC, no-op passed.
- Same local Chromium 158 benchmark, synthetic corpus, two writes and five reads/inspect per size. IO limits identical. No performance improvement claimed: short measurements vary across runs, and JS heap samples are not process peak.

| bytes | write before p50/p95 | write after p50/p95 | range before → after p50/p95 | inspect before → after p50/p95 | write observed heap before → after bytes |
|---:|---:|---:|---:|---:|---:|
| 1,024 | 46.9/68.0 | 16.4/26.2 | 70.7/102.7 → 6.5/7.7 | 42.9/76.1 → 4.1/139.7 | 2,548,637 → 2,564,603 |
| 65,536 | 235.6/241.9 | 36.5/37.1 | 25.0/30.2 → 5.7/9.5 | 12.9/54.0 → 6.2/8.4 | 4,240,141 → 4,050,731 |
| 1,048,576 | 240.4/388.6 | 217.9/396.3 | 27.8/58.2 → 18.4/28.5 | 8.8/25.7 → 10.2/15.5 | 21,840,087 → 20,294,589 |
| 4,194,304 | 442.7/906.0 | 488.4/1073.8 | 29.7/52.3 → 20.2/24.2 | 10.6/19.8 → 8.4/11.2 | 85,302,782 → 85,213,100 |
| 8,388,608 | 1833.6/2681.8 | 1804.3/2263.7 | 31.9/45.8 → 20.6/33.7 | 16.0/20.4 → 9.5/12.9 | 107,232,284 → 121,515,462 |
| 16,777,216 | 3071.0/5019.7 | 4496.4/4896.4 | 37.7/50.4 → 24.6/29.8 | 12.4/46.9 → 12.9/18.7 | 150,168,869 → 164,471,507 |

No changed byte-processing algorithm or storage operation. 16 MiB write p50 and sampled heap increased in this run while p95 and range decreased; do not infer a statistically significant speedup or memory regression from two samples. Future PR-03/04 must investigate high transient allocation without relaxing integrity. Full cloud/physical device metrics remain NOT_MEASURED. Rollback: revert this single source/test-document commit; no DB version or data migration. Next: PR-03 shared verified-manifest core after CI/checkpoint.
