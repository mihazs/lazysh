---
"@lazysh/client": patch
---

fix(terminal): redraw the Native terminal at the right scale after moving to another screen

Moving the window to a display with another scale factor now places the Native surface and measures its cells again, even when the pane keeps the same size.
