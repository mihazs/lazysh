---
"@lazysh/client": patch
---

fix(zellij): say when Zellij answered Jump To with an empty client list

Jump To called an empty reply from Zellij an unreadable client list. It now says the list was empty. Jumping stays refused either way, and Refresh reads the list again.
