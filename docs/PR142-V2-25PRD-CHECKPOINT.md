# PR142 V2 25 PRD checkpoint — 2026-12-27

Input: Cluster_New-o2_LPS_WPS_Viewer_Observability_V2_25PRD.md. Baseline main d3fb9db; takeover head bc2824d (26-file advance over prior audit fdd707d). This is an incremental security and discovery update, not release acceptance.

| PRD | State | Evidence / remaining |
|---|---|---|
| 01 | PARTIAL | Pinned main and PR head/diff; original audit and this checkpoint. Full cross-module API inventory still needed. |
| 02 | PARTIAL | Stable admission ID, receipt and error contracts; no unified WPS/LPS local/cloud selection. |
| 03 | PARTIAL | Validated deployment-owned definitions, client store retained; no user-managed authoritative migration or persistent per-command CAS. |
| 04 | PARTIAL | No caller-plan fallback; admission and claim verify canonical plan, explicit unconfigured/denied/QUERY statuses; durable one-time QUERY grant and cross-isolate revocation pending. |
| 05 | MISSING | No complete LPS device/command/task extension mAPI. |
| 06 | MISSING | No supported local daemon transport. |
| 07 | PARTIAL | Existing paired Windows relay; fresh trusted detached Agent submission still unsupported. |
| 08 | PARTIAL | Checked admission, original encrypted plan comparison, deterministic ID, conflicting operation rejected; cross-route unknown ACK cannot be tested without local transport. |
| 09 | UNVERIFIED | bc2824d adds bounded capture and protected terminal outbox, UTF-8 limit; real Windows CI required. |
| 10 | PARTIAL | bc2824d separates observer abort and explicit cancel, retry heartbeat; restart/receipt expiry and real device policy testing outstanding. |
| 11 | PARTIAL | Existing browser guards; trusted cross-host target arbitration absent. |
| 12 | MISSING | No Database authority migration/full LPS permission integration. Stay fail-closed. |
| 13 | PARTIAL | Existing browser WPS mAPI; no unified route capability matrix. |
| 14 | PARTIAL | Existing durable task admission; no portable WPS background execution. |
| 15 | PARTIAL | Same ext leaf and new WPS display alias; test policy, discovery/metadata and same-count catalog change; backend MCP extension runtime explicitly unavailable. |
| 16 | MISSING | Dynamic register/update/unregister API not implemented. |
| 17 | MISSING | Detached Agent still first-round-only, no durable LPS/WPS multi-round continuation. |
| 18 | UNVERIFIED | bc2824d repairs bounded UTF-8 and PDF ready/failure, adds tests. Real Chromium CI pending for takeover head. |
| 19 | PARTIAL | PR142 built-in Viewer API for mounted sources including images; Chat/Note and external source grants still incomplete. |
| 20 | MISSING | External Viewer registry and sandboxed renderer not implemented. |
| 21 | PARTIAL | Mounted editor grant, version checks and existing Viewer UX; complete cross-provider safety and performance pending. |
| 22 | PARTIAL | bc2824d Provider and policy catalog adds LPS/Viewer; this update makes relay config status truthful. Effective parameter lifecycle incomplete. |
| 23 | PARTIAL | Existing log and counters; durable aggregate, coverage and latency percentiles pending. |
| 24 | MISSING | Shared on-load probe intent, TTL/lease and testing pending. |
| 25 | MISSING | No release acceptance or production deployment in this branch. |

Strict DONE 0/25; 15 PARTIAL, 2 UNVERIFIED, 8 MISSING. These statuses deliberately count only the full new acceptance criteria, not the number of source changes. Local final full Node suite: 496 passed, 24 skipped, 0 failed (520 total); Python build tests 7/7; Worker build passed. PostgreSQL, Windows and real Chromium deployment verification remain CI/production gates. See workflow runs for exact latest SHA results. See LPS-RELAY-AUTHORITY-ROLLOUT.md for the deployment blocker: existing arbitrary browser plans must not be restored for compatibility. No SQL migration or production deployment in this batch.
