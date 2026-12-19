# V11 — Log management and MCP recovery

## Inventory / coverage
| Event source | USER (local) | SYSTEM (server) |
| --- | --- | --- |
| Google sign-in, rejected trusted callback | Workspace opened after sign-in | Existing transactional auth chain |
| Google/visitor sign-out | Sign-out request and HTTP response | Google sign-out added; visitor lifecycle retained |
| Visitor allocation | Workspace and refresh | Existing lifecycle records |
| WPS parse, execution, command policy and settings | Existing command start/end, grants; add busy and closed rejection | Remote task queue, claim, permission phase, completion, cancellation, expiry; settings and management |
| Local mount/permission changes | Add action outcomes (no file paths or bodies) | Not uploaded; local USER boundary retained |
| OAuth MCP | Browser connection/claim/disconnect | Consent allow/deny and successful token issue/refresh; rejected token requests remain console diagnostics |
| HTTP | Workspace API response or failure | Selected task transitions with HTTP route/status; not full per-request tracing |
| Network / background wake | Agent disconnected/reconnect, bounded validation retry | Validated claimed-task heartbeat |

System event rows are appended to the existing INSERT-only events table, with actor IDs from validated credentials. No migration is required when V10 schema is installed. No raw commands, file bodies, tokens, or OAuth query strings are uploaded by these additions. Audit persistence is best-effort for new MCP events; an unavailable DB emits a fixed console diagnostic, rather than misreport an already committed task. The account's existing scoped system-log read remains unchanged; no system-log deletion API is introduced. All logs are not exhaustive: unauthenticated traffic, rejected token exchange/refresh, idle polls and browser events while the OS is suspended are not durable per-request logs.

## Deletion
- Workspace deletes only the exact event IDs in the current filtered snapshot, including across pages; local account only, with confirmation.
- WPS history deletes matching **finished** command start/end groups. Pending commands are excluded.
- The type control offers ERROR Log and HTTP Log; an HTTP error can match both.
- System audits remain read-only. User local storage errors do not falsely report successful deletion.

## Recovery
- Browser wake (focus/online/visibility/pageshow/resume) restarts idle polling or revalidates the currently claimed task.
- Retry only transient validation/phase failures; never retry a claim or execute a task again.
- Heartbeat while a claimed task is awaiting approval; server updates last seen at a throttled interval.
- Both wall and monotonic expiry checks; server validates on each protected operation. No extension of task or agent session TTL, no bypass of user approval, browser or RWXD policy.
- An OS-frozen/discarded tab cannot access a local FileSystemHandle until it resumes. Expired/revoked tasks remain closed; uncertain mutation outcome requires inspection, not replay.

## Validation
Local build and Python unit test suite, dependency-free Node regressions. Chromium layout coverage for 320/375/1280 widths and six languages added to CI. Production Worker/Neon/MCP and physical device sleep must be checked after deployment; local simulation is not a live test.
