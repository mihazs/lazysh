---
"@lazysh/client": patch
---

fix(terminal): keep lazysh running when Windows resets the graphics device under the Native terminal

A driver reset or update no longer freezes the Native terminal or closes the app. The terminal is drawn again on a new device, also with other terminals open in the background.
