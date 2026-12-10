---
"@lazysh/client": patch
---

fix(herdr): refuse to recreate a vanished managed Herdr session

Existing-only SSH and Mosh attachments use the managed client's guarded no-autostart path even if its server vanishes after preflight. Explicit Open and system Herdr retain their current behavior.
