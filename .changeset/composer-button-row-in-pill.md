---
"@lazysh/client": patch
---

fix(agents): keep the Agent composer's button row inside the message field at its height limit

A long draft now scrolls inside its own box while attach, terminal, mode and Stop stay in the field under it, above the keyboard. On a window under 620 px tall the field stops at 30% of the screen, not 40%.
