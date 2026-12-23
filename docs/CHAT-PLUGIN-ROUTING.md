# WPS × Imagine × Web Chat tool routing fix

Base after PR #107: \`fc8c0f6\`.

## Cause and changes

- Chat's WPS linker previously passed all commands to the WPS-only parser, collapsed parser exceptions to INVALID_TOOL_ARGUMENT, and routed only the dedicated tool names to the Plugin host. The browser also failed to opt into the backend's existing Imagine/Web tool schemas.
- Select the authoritative parser by registered root; full registered path and flags are required. WPS-wrapped Plugin commands and dedicated tools use one existing room-scoped Plugin host and Gateway, retaining task/call IDs, abort signal, live policy and permission checks. Structured payloads use the dedicated tool; MCP remains one wps tool and retains source restrictions.
- Return safe, precise error codes; registered paths and missing flags only, never raw arguments, provider exception text, or secrets. Unknown commands are rejected. Backend diagnostics and tool descriptions use the same registry.
- Normalize signatures across Plugin wrappers and equivalent argument/flag order. A confirmed deterministic failure is not executed again in the same task. The existing maxRepeatedTool still stops the loop; a new task has fresh state. Transient and WPS Stream/Collab execution results do not acquire a blanket failure cache. The existing checkpoint history reconstructs repeat counts; safe retry/error counters are recorded in the task meter.
- Browser model requests now explicitly advertise the available Plugin schemas when tools are allowed. Per-call ledger receipt IDs prevent reusing the same call in a task without changing the actual Chat task ID.

## Evidence

The complete model-fixture Chat chain exercises WPS command.list, WPS-wrapped web search, imagine inspect, SSRF, missing flags, unknown commands, policy DENY, Provider absence and repeated alias suppression. The Chromium fixture exercises both dedicated and WPS-wrapped tools via Chat, real rendered attachments, activity and persistence, and a missing Provider without retry execution. The tests deliberately use controlled providers; no claim of a real external provider call or actual token savings. The reported 107,853 tokens is an observed prior run, not a proven attributable cost. No SQL changes.
