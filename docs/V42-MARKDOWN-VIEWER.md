# Markdown Viewer V42

Feature revision V42, based on main V52. The application-wide release remains V52; this feature does not roll back the repository release or change Collab, WPS, or the database.

- **CP01–CP02:** The Markdown Viewer renders Mermaid through the existing opaque-origin sandbox, then displays the SVG in ordinary image mode. No per-diagram controls, borders or independent viewport. The source editor retains the exact original text. The inline image reuses the bounded cache keyed by source and resolved palette. The separate Chat bubble renderer keeps its existing controls.
- **CP03–CP05:** The existing Viewer gesture guard applies scale to a single document layer. Its scroll viewport supplies bounded x/y translation and preserves the pinch point as the midpoint moves. Zoom is limited to 1–3×. Zoomed touch drag, Ctrl/Command-wheel, keyboard zoom, and middle-mouse drag operate on the content, not toolbars. At 1× native scrolling remains intact; closing resets local state.
- **CP06–CP07:** Chromium regression checks cover Mermaid contrast inputs/cache, isolated SVG, source fidelity, mobile pinch/pan, wide layout and desktop wheel. The math, PDF and image regression suites remain enabled. Browser automation does not replace physical Android/iOS, Safari, or physical trackpad testing.
