# V21: reduce work during chat generation

V20 rebuilt the visible transcript (messages, equations, tool logs and attachment observers) and queued an encrypted IndexedDB snapshot on every provider delta. Pasting multiline drafts could also issue many intermediate writes before generation began.

- V21 keeps the existing message nodes in place. During generation, deltas append to one text node in batches on animation frames. When output completes or the user stops, only that reply is rendered as Markdown/MathML/SVG, once. Explicit navigation and theme changes still render their new view normally.
- Drafts and partial replies checkpoint roughly every 350 ms without piling up background writes. Tool execution, token accounting, completion and stop continue to use durable saves. An orderly close drains pending accepted text; a browser or OS crash can lose the text after the last successful checkpoint. No database schema or permission changes.
- Follow the output only when the reader is near the bottom. Scrolling up does not snap them back to the newest part. The stop control still works, and confirmed partial replies persist after reload.
- The authenticated Chromium fixture streams 360 controlled deltas with a 375px viewport, checks that the original message and streamed row stay mounted, preserves a deliberately moved scroll position, checks bounded text paints and room writes, and verifies Markdown and retained text after reload. Timing and counts from the fixture are not a production performance guarantee; no physical-phone or real provider load test was performed.
