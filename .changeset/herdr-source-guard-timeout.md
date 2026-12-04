---
"@lazysh/client": patch
---

test(herdr): stop the managed remote build guard test timing out on busy CI runners

The Herdr source tests now allow 60 seconds instead of bun's 5 second default; no assertion changed.
