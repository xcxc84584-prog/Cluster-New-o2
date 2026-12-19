# V24: Full-window Markdown attachment viewer

- While a Markdown attachment is open, its native dialog and Chat iframe
  cover the full visible workspace. The workspace header is restored when
  the file closes; history, image and other dialogs keep their own sizing.
  The viewer follows visual viewport changes, including a mobile keyboard.
- The left drawer and its shade stay anchored to the actual workspace header
  after closing the viewer, so the title and version are not hidden behind it.
- Square outline buttons retain the palette and accessible names. Symbol
  buttons are 44×44 CSS pixels, and the document body scrolls independently.
- The attachment preview uses original self-hosted STIX Two Math for native
  MathML. Display formulas are centered, inline formulas follow prose,
  and large formulas scroll horizontally from their leading edge. When
  sentence punctuation follows a closing display delimiter, it stays
  with the formula without becoming part of the TeX.
- Raw Markdown, editing, downloads, existing SVG safeguards and storage
  formats remain unchanged. No SQL or model changes are needed.

Validation uses Chromium. The release does not claim a physical-device or
provider test.
