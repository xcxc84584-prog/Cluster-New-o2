# UI localization

Cluster supports Traditional Chinese, English, French, Japanese, Spanish, and Hindi. The sign-in and workspace language control updates visible text and accessible names. Standalone MCP consent uses the browser’s Accept-Language, with English as the fallback.

| Area | Translated UI | Stable data |
| --- | --- | --- |
| Sign-in | Guest retention, connection/failure messages, settings and palette control names | Cluster and Google brand names |
| Log | Fixed field captions, scope, and controls | Stored messages, exported JSON, dynamic attribute names, event IDs, AND/OR |
| Permissions | Mount, search, status, and progress controls | File names, encoded RWXD policy and mode symbols |
| WPS | Session and failure feedback, approval field captions, log status displays, settings and FAQ | Commands, filter values, machine error codes, technical names, units, and serialized logs |
| MCP consent | Page headings, explanation, and action names | Application name supplied by the client, redirect URL, and consent protocol |

Keep each UI row on its existing grid tracks. Increase a shared row’s height when its longest label needs more room; keep neighboring controls aligned and readable. On small screens, size compact button captions proportionally rather than shrinking a single label. A long message may wrap without changing sibling column widths. Use browser tests across all six languages and existing mobile/desktop breakpoints when changing labels or shared rows.
