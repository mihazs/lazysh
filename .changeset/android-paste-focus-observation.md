---
"@lazysh/client": patch
---

test(android): keep optional paste-focus evidence separate from strict input validation

A missed diagnostic-only WebView callback is recorded with its dispatch state and timing. The real focus, five-second input deadline, exact pasted value and Agent view delivery assertions remain strict.
