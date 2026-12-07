---
"@lazysh/client": patch
---

fix(terminal): keep the native engine's selection highlight on its text when a resize re-wraps the line

A selection made in the native terminal engine now stays on the text you chose when the window, the keyboard, rotation or the font size changes the width of the terminal, as it already did with xterm.js. Copy still returns the chosen text.
