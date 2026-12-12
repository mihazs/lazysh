---
"@lazysh/client": patch
---

fix(chat): keep the first terminal destination request active

Chat keeps the first explicit destination request pending until its reply arrives, then shows the destination for confirmation.
