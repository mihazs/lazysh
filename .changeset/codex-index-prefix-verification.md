---
"@lazysh/agent": patch
---

perf(agents): read indexed Codex conversation pages faster

Avoid rereading the same rollout prefix between indexing and page projection. Selected records and the full captured prefix are still verified before the companion returns the page.
