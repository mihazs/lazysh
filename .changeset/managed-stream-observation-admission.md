---
"@lazysh/client": patch
---

fix(agents): keep managed Herdr from interrupting long native Sends with a background check

A staged prompt can wait for its current editor observation to finish before the next chunk is sent. It is never resent after dispatch.
