---
"@lazysh/client": patch
---

fix(terminal): keep the floating composer usable above a tall keyboard

The floating terminal composer can use the remaining terminal height when the keyboard leaves little room. This keeps more draft text and the Send control visible.
