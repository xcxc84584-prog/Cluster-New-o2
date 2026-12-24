# BYOK Attachment Send Bug Fix — PR-01–08 audit

Base: main `0585f6eaf2ee2b194c4ffe37cdd44888fd851455` (PR #115; includes #114). This fixes a model-binding consistency failure and the ambiguous local-only feedback without giving attachments to an unbound/shared model. No new UI controls, API endpoint, SQL, provider, or permission model.

## Evidence and root cause boundary

The production Worker `assets/chat/panel.html` was fetched and its SHA-256 matched the main source (`b116ae217e539ac23393c962fbf16267f1250f0df6332d1fe900d779bd0d2455`). Inspection establishes that the reported old local-only notice is only emitted by `send()` when the effective model is not BYOK and not None (the Web path). Presence of an encrypted API key alone does **not** prove the selected room currently uses a personal model. The user's specific historical local room state/key was not accessible; do not claim certainty about that individual incident.

A concrete underlying consistency bug was reproduced with actual Chromium IndexedDB and two real `openChatStore` instances. With a Web model preference, inject another room's Luna personal-key commit between the first reader's model-metadata decrypt and later credential read. On the old code the new-room reader observes **Web + present personal key**, so attachment send takes the local-only branch. On the fixed code the same interleaving observes **Web + no key** (the coherent old snapshot); subsequent claims observe Luna + matching key. The fixture uses fake keys, isolated IndexedDB and real encrypted records. This proves the torn preference read, not the identity of the user's specific fault. The old ambiguous branch also made a legitimately Web-bound room with a personal key configured in a different room appear broken.

## Changes

- `modules/chat/storage.mjs`: both encrypted model-preference records read in a single readonly `actors` transaction before async decrypt; explicit sealed null is not a reason to revive a legacy key. Current-room binding is read under the owned exclusive room lease from a single readonly `rooms` + `actors` snapshot; no global-preference credential substituted for an existing room.
- `modules/core/ai-profile.mjs`: authoritative pure `attachmentSendMode` distinguishes LOCAL_WEB, LOCAL_NONE, REBIND and BYOK; never promote from key existence. Existing `isByok` and profile/legacy pause semantics preserved.
- `modules/chat/panel.html`: for pending attachments, reconcile committed current-room binding with composer state under the existing send gate; do not confuse a DOM selection, another room's preference or dormant key with actual binding. The pre-send and retry paths use the same authoritative read. Web/None keep local storage with distinct six-locale notices; missing key preserves pending attachment and prompts rebind. No new buttons/panels, no new network operation. Fail-before-request does not send unnecessary cancel traffic. B mode and persistent task/message identifiers are unchanged.
- `modules/chat/ai-io-processor/model-attachments.mjs`, `linker.mjs`, `backend/src/plugins/chat-api.mjs`: share the known-incompatible model-family guard; browser preflight fails before file body read and HTTP, and Worker independently refuses unsupported model families; custom capability unknown is not falsely marked compatible or incompatible, provider error remains actionable. Existing native `input_file` / `input_image`, selected attachment IDs, scope/size/magic checks and actual usage remain.
- Client local unified logs: opaque room/run identifiers, effective model mode and provider, coarse attachment count/type, presence (not value) of credential, binding decision, HTTP dispatch / run start / result and symbolic error. `backend/src/log-contract.mjs` and existing `chat-api` audit include only explicitly allowed attachment metadata and actual upstream dispatch boolean in existing round audit row (not a second telemetry request). No filename, file bytes, key or raw request/error bodies.

## Verification matrix

| Requirement | Evidence |
|---|---|
| PR-01 Model binding | Reproduced deterministic old/new preference interleaving on actual Chromium IDB. Explicit local room authority, no key-only promotion. Browser switches and reopens separate Luna/Sol rooms, validates exact fixture key and room ID; reload and encrypted missing-key injection. |
| PR-02 Attachment pipeline | Browser tests pure PNG, text + PNG, multi-PNG, PDF, no send before press. Node tests actual Linker → Worker handler → fixed Responses HTTP endpoint fixture verifying native image/file data and completion with usage; not a live paid provider. |
| PR-03 Local decisions | Browser Web/None local-only, key lost → rebind with pending preserved, unsupported model preflight and format rejection. Worker validates independent BYOK source. |
| PR-04 Consistency | Existing saved message, immutable chosen IDs, double-click exact request count, scoped room re-open, persisted pending after reload, same-message explicit retry; unknown outcomes retain confirmation. |
| PR-05 UI/i18n | New Web/None notice texts across six languages, preexisting rejection/rebind/format/missing/Agent diagnostics, same composer and theme, no layout edits. |
| PR-06 Audit | Test server event fields actual dispatch and no sensitive body/key/filename; test client local dispatch/rebind/local decisions and redaction. |
| PR-07 Regression | `tests/chat_attachment_send_ui.py` covers actual request payloads, no auto-send, duplicate prevention, room isolation, retry and existing observer rules. `backend/test/ai-profile.test.mjs`, `backend/test/chat-attachments.test.mjs` test mode guards, worker contract, model capability, usage and duplicate admission. |
| PR-08 Integration | Build/system and existing test suite; CI required before merge. |

## Twelve-standard check and limits

S1/2: attachment record IDs, existing chunk storage and durable IndexedDB message/task receipts unchanged. V3: paired read and strict model validation, exact selected IDs and MIME/magic/size contract. DS4/5: encrypted AAD-bound room credentials, exclusive room lease, no arbitrary credential or provider re-routing, redact logs. T6/7: existing request/body/profile caps, abort and actual round admission, no additional upstream call to check binding; no duplicate/unapproved retries. P8/9: existing Chat Task and Linker native Responses conversion reused, pure mode decision shared by composer. P10/11: existing lifecycle, MainCore policy and event chain preserved. Log12: bounded local structured events and allowlisted existing backend audit-row metadata. No migration or new network round trip other than real model requests. PostgreSQL-dependent tests are left to CI when local PG is absent. No real paid account, production sign-in or physical phone used; exact historical state not captured. User can verify the final behavior using their explicitly bound compatible personal model after deployment.

## Executed results

- Before/after standalone real Chromium storage-race test: baseline `firstMode=web, firstHasKey=true, nextMode=luna, nextHasKey=true`; fixed `firstMode=web, firstHasKey=false, nextMode=luna, nextHasKey=true` for the identical injected interleaving.
- Full local Node: 308 total, 302 passed, 0 failed, 6 PostgreSQL fixture skips. Attachment-specific Node tests: 7/7. The pure PNG test verifies actual Worker HTTP input with exactly one `input_image` part and no placeholder text, then completes the real Linker using a controlled provider SSE response. Audit test asserts no API key, filename or base64 data in logged event.
- Worker/Pages build completed. Extended Chromium attachment UI passed including single/multiple images, image+text, PDF, reload, scoped Luna/Sol rooms, Web/None, missing-key fixture recovery, retry, duplicate click, actual request payload, no cancel call on local preflight failure and log redaction. Real paid provider, real physical devices and production user local storage remain unverified.
