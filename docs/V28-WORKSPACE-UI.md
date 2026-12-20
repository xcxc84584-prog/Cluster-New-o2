# V28 — Workspace toolbar and Markdown Viewer

## Scope and compatibility

- Based on V27 main. No schema, WPS/Artifact permission, MCP/CLI, model profile, renderer or storage API change.
- Workspace header collapses only its navigation/settings row. Its 9px seam remains; the transparent hit area is 44×24px. The grid-track transition uses MainCore's `TOOLBAR_COLLAPSE_MS` (200ms), substituted by the build. Reduced-motion disables the transition. Existing header ResizeObserver keeps the sidebar/shade anchored.
- Existing UI local storage persists `cluster-o2-toolbar-collapsed`, with safe fallback to expanded when unavailable. Restore before first paint. Explicitly collapsing also dismisses any open navigation/settings popup so there are no inaccessible controls. The choice is per browser/origin, not server-synced. V27 ignores the additive key.
- Markdown Viewer retains its existing plugin, visual-viewport sizing and host write/download APIs. Symmetric header side tracks keep the unmodified file name centered and truncate display only. The single bottom row has Save, mode, search and previous/next; Save is disabled when unauthorized, unchanged, or busy. Search counts and save/error feedback remain accessible live status text.
- Outline clicks, content clicks, searches and mode changes no longer dismiss the outline; explicit outline toggle/close or Escape can dismiss it. The outline and document have independent scrolling. Mode changes restore the last scroll position for each document mode.
- UI CSS uses existing palette tokens, six-language labels, and uniform controls. No added per-click telemetry or storage of sensitive file content.

## Verification

Existing CI suites cover workspace/auth/chat layouts, navigation anchor, reduced motion, rapid toolbar reversals, local state restoration, palette/language and viewport changes, plus the real browser Markdown and Artifact plugin tests. Markdown tests cover the centered/truncated name, single bottom row, mobile outline persistence, independent scrolling, safe/read-only saves, search, downloads, math and SVG. Physical-device keyboards and assistive technologies require additional device acceptance; viewport resizing in Chromium is not a real keyboard test.

## Release

Build with `python scripts/build.py`, deploy Worker/assets together using the existing release process. No SQL migration or new Worker secret is required. Roll back Worker/assets together to V27 if needed; the additive local UI key is ignored by older versions.
