# S1 Chat Runtime: same-browser multi-window

Scope: Cluster New-o2 total implementation list 01–08, against main at d77276c. This is not S2 background execution or the separate Collab S1 plan.

| Checkpoint | Implementation and verification |
|---|---|
| 01 Audit | Existing actor isolation, encrypted IDB, room Web Locks, per-tab draft pointer, streaming checkpoints, model request controls and existing Collab command gates are reused. |
| 02 Lifecycle boundary | The room replica has its own subscribe/refresh/dispose API. It never runs models or commands. Execution stays in the foreground writer; durable execution and cross-room scheduling remain S2. |
| 03 Multiple windows | Open an already-owned room via History to follow it. The toolbar title is read-only and the composer, editing and append actions are disabled. Another room can still have a different writer. |
| 04 Local transport | Actor-scoped BroadcastChannel v1 signals successful revisions, not content. Coalesced signals cause bounded IndexedDB reads; a previous room's in-flight response cannot repaint a new room. Focus/visibility reconcile missed notifications. The browser/origin boundary, not the channel, is responsible for confidentiality. |
| 05 Arbitration | Existing room Web Lock gates durable mutation and model execution. Room writes validate the encrypted header revision before commit. Replica reads header and latest page in one readonly IDB transaction with no key reads or attachment bodies. No schema migration. |
| 06 One execution owner | Only a writer can send/resume/execute. Existing Task ID/checkpoint/linker rules are unchanged. Readers neither replay prompts nor receive credentials. Unknown provider/tool outcomes are not blindly replayed. |
| 07 Sync | Committed text/attachments and bounded periodic checkpoints mirror AI text and tool activity. While running, mirrored answer text is displayed without Markdown reprocessing. This is not a network or provider-token fanout. |
| 08 Recovery | A following tab reloads back to the room, and may explicitly claim its write lock once available. Closing the writer does not guarantee background completion. A takeover reloads the committed state and only the existing eligible checkpoint may be manually resumed. |

The twelve standards are applied to this change's scope: existing split storage and encrypted record boundaries are retained (01–02, 04); revision/atomicity checks and Web Lock ownership are explicit (03, 05); replica delivery is bounded and versioned with no secrets in the event (06–07); the side-effect-free replica exposes its own API and close lifecycle (08–10); protocol version and takeover wait come from MainCore (11); read-entry and successful takeover use the existing local event contract without payloads (12). This is not a certification of independent backups, cross-device recovery, remote runtime, or the whole repository. Message-page synchronization is a bounded snapshot per commit notification, not a persistent change log or a full-history diff. Browsers without BroadcastChannel reconcile on focus/reload; simultaneous editing is intentionally not enabled. No Neon or Cloudflare API polling added.

Tests: local actual Chromium with isolated OAuth and provider fixtures, local IndexedDB and Web Locks; Node unit tests cover coalescing and stale results. See `tests/chat_multitab.py` and `backend/test/chat-room-replica.test.mjs`. Real providers, physical mobile, and production deployment are not verified by these tests.
