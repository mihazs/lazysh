---
"@lazysh/client": patch
---

fix(agents): say when Antigravity history cannot be reloaded

A failed **Reload conversation history** was reported as a failed reconnect. The current conversation stays open in both cases.
