---
"@lazysh/client": patch
---

fix(terminal): redraw the native terminal at the right scale after moving the window to another display

With the Native engine, moving the window between a standard and a Retina or high-density display left the
terminal drawn at the old scale until something else changed the layout. It now follows the display at once.
