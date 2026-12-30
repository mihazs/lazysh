---
"@lazysh/client": patch
---

fix(terminal): keep a held finger drag scrolling when the keyboard shortens the terminal

A drag that started low on the screen no longer sends its mouse reports to the new last row (the tmux status line, where
a wheel switches windows). In Herdr the rest of the drag is no longer dropped until you lift your finger.
