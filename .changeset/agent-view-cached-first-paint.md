---
"@lazysh/client": patch
---

perf(agents): paint cached Agent view conversations from the latest turn first

Reuse one locale-aware timestamp formatter per timeline render. Show the newest complete cached turn immediately on a warm reopen, then mount the older cached turns without moving the reader; explicit search still reveals the whole cache.
