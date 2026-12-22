# S1/S2: bounded parallel local runtime

Continuation of #81–84, not a separate runtime or new database. Local task slots are keyed by room; the per-document ceiling derives from MainCore's existing actor task limit, while the Worker still authoritatively admits actor tasks across tabs. A room has one writer via its existing Web Lock. Switching away from an admitted BYOK model request moves its in-memory state into the original-room slot (including encrypted checkpoint writes with keepActive), leaving the new room independent. Each detached slot can be stopped separately. The current foreground composer is never a second entry point for an observer or the detached room.

By default the detached response still stops at TOOL_READY and stores the existing resumable checkpoint. An explicit per-live-task "Continue tools in background" allows subsequent rounds while the originating document is alive. This is **not** a permission grant: WPS uses the original command gateway, with its existing policy/consent and mount checks; the Artifact CLI is bound to the original captured room store, message, task and persistence functions. QUERY continues to require normal approval; DENY, expiry, abort, failed storage, invalid session, and revoked leases remain enforced. No detached execution is promoted to owner, remote MCP or Collab authority. The command gateway still arbitrates local WPS concurrency; it may return COMMAND_BUSY rather than dispatch simultaneous unsafe mutations. Explicit cancellation at a safe paused checkpoint removes the continuation payload; unknown in-flight operations are never replayed.

History summaries use only a small encrypted status projection (last committed state, not a guaranteed live heartbeat). Local and cross-window notifications refresh only visible history rows, with coalescing and no network polling. Older summaries without status remain compatible. Six language labels and existing palette variables are retained.

## Validation

- Existing multi-window/replica, storage, stream, quota and checkpoint regression tests retained.
- New task-runtime unit coverage: duplicate task and room rejection, cap, room-specific visibility, selective cancellation, stale handles, document disposal.
- Extended real-browser fixture test: two concurrent BYOK rooms from the same document, independent cancellation, independent foreground draft, original-room results, history projection; explicit opt-in for an original-room tool round and subsequent provider round.
- Local build, Node and Python tests; Chromium requires CI in the current environment (no installed browser executable). Provider calls in browser tests are fixtures.

## Remaining gates

This is local execution, not guaranteed when browser/OS suspends or closes the owning document. No new remote credential grant, durable remote scheduler, local/remote fencing protocol, automatic cross-device handoff, or deployment is included. Collab autonomous child Agent orchestration and background mount/tool recovery need dedicated authority and end-to-end validation; existing restrictions are intentionally unchanged. Navigating while an uncompleted local tool is executing is still blocked rather than transferring its ownership. Do not mark PR 15, 17 or 18 as complete from this implementation alone. Do not merge until required CI passes.
