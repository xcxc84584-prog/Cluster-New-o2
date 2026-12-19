# V25: Markdown outline and viewer controls

The outline is a nested list built from the existing ordered Markdown
headings; skipped heading levels don't insert empty rows. A branch's chevron
toggles its own descendants without navigating. Its title jumps to the
heading. Closing/reopening the outline preserves collapsed branches for the
currently rendered source; changes to the document rebuild the outline.

On narrow viewports the outline occupies the area under the document header,
with independently scrollable rows and its own Close button. Selecting a
chapter returns to the document at that heading. On wide viewports the outline
stays alongside the document. Long titles wrap with aligned branch controls.

All primary toolbar buttons are equal 44 × 44 px rounded squares, with matching
icons, localized labels, hover/focus states and the global palette. The
search field is 44 px high and adapts to the available width.

Chat attachment cards and expanded groups only show View if the file is\npreviewable. Unsupported sent files are informational; the composer still\nlets users remove unsent files. Download remains in viewers and in existing\nexplicit export flows.\n\nNo changes to document bytes, Markdown parsing, database, model or permissions.
Tests use Chromium desktop and mobile-sized viewports.
