---
"@lazysh/client": patch
---

fix(terminal): redraw the native terminal at its new size as soon as it is resized

With the Native engine, a shorter terminal could keep drawing the previous, taller grid until the program printed again, leaving its
bottom rows hidden under the key bar.
