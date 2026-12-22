# Chat multi-window editing lock UI V2

Scope: the existing same-origin, same-actor Chat composer and S1 room arbitration. The normal and observer composer share the original three-column grid, 46px buttons, theme and localized controls. The observer has a read-only, single-line input, a lock and ellipsized localized prompt; its send button is an icon-only window/arrow takeover button. No persistent banner. The full prompt and action are accessible via names/tooltips. The attachment control is disabled, not removed. Read-only previews and native downloads retain their existing paths; write actions are disabled.

## Handoff semantics and safety

- The authority remains the existing exclusive room Web Lock and encrypted IndexedDB revision/transaction checks, **not** BroadcastChannel, a second permission flag, or a new remote endpoint. This is same-browser arbitration, not distributed cross-device/server ownership.
- The request carries only opaque room identity and a deadline on the existing actor-scoped channel. A request conveys no ownership or credentials. The claimant must successfully acquire the existing Web Lock and reread the room before enabling editing.
- An idle writer in Chat without an open modal or selection freezes its composer/title and operations, persists its newest draft and pending attachments via the existing save queue, then voluntarily releases the lock and becomes an observer. Readers never obtain the stored draft or credentials until claim succeeds. The acquired draft remains the same room draft, not a replacement.
- During a pending takeover, the send/takeover control cannot repeat the operation. Busy, failed, closed or older writers that do not acknowledge are not forcibly interrupted. The request expires after the MainCore policy's 2.5 seconds; an expired handoff must not release the owner. The observer remains locked and shows a concise localized error.
- An active model/tool/task, modal or file operation is not cancelled. No new SQL, IndexedDB migration, network polling, credential transport or Agent lifecycle path.

## Verification

Run the existing `tests/chat_multitab.py` real Chromium workspace fixture, including idle handoff with draft retention, three-window contention, unavailable/busy writer, reload state, attachment native download, layout at four widths, all six languages and every existing preset plus custom palette, and existing streaming/detached-task checks. Node room-replica tests cover actor scoping and expiry-bearing requests. Controlled OAuth/model fixtures are not actual production provider or physical-device/mobile-keyboard acceptance.
