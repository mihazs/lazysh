---
"@lazysh/client": patch
---

fix(agents): stop terminal mirroring from deleting the Agent view draft

Mirroring is now silent (no status line), and a lagging, partial or empty terminal reading no longer replaces what you are typing.
