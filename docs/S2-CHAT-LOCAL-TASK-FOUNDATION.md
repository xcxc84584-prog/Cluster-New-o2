# S2 local task foundation and S1 continuation

Stacked on the S1 multi-window PR (#81). No schema, deployment, secrets, network endpoints, command policy or version change.

- S1 encrypted room headers carry only the immediately previous revision's bounded changed/removed message sequence list. A reader at that exact revision reads changed message metadata and the validated header in one IndexedDB transaction. Otherwise it reconciles a bounded current page. An unchanged room does not read any message page. Attachments stay on demand. This is not a durable all-history journal.
- The existing task linker now uses a dedicated local lifecycle handle. Workspace switches (including Chat → Logs → Chat) detach presentation, not the request or durable checkpoints. While not visible the page stops enqueuing stream paint; updates persist and reappear on return. Logout/disposal stops the local task; the window must stay open and browser/OS suspension can interrupt execution.
- This starts 09–10. It does **not** yet move a task between chatrooms, permit concurrent execution from one workspace, add a credential broker or remote runtime, or change the handling of permission prompts. 11–18 remain separate. No authority is obtained through the replication channel or lifecycle component.
- Acceptance uses fake provider responses with real Chromium storage/windows/locks and local command display state; it is not a live model or native-device test.
