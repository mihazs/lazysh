---
"@lazysh/client": patch
---

fix(agents): stream native drafts beyond localStorage quota with a durable receipt

The composer saves a transfer receipt next to the draft and waits for it before sending. If persistence is unavailable, a stage is cancelled without submitting and the draft stays in Agent view.
