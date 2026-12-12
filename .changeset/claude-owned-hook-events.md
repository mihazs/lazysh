---
"@lazysh/agent": patch
---

fix(hooks): remove only Claude hook events created by lazysh

Removal now restores absent event arrays while keeping pre-existing empty arrays and foreign groups. Older receipts remain readable but cannot prove that an event array was created by lazysh.
