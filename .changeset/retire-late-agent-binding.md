---
"@lazysh/client": patch
---

fix(agents): keep the newest conversation when reopening Agent view

A transcript lookup that finishes after its view closes no longer replaces or clears the remembered conversation for that terminal.
