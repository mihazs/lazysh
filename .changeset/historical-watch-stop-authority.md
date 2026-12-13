---
"@lazysh/client": patch
---

fix(agents): withdraw stale Stop controls when the live watch reconnects

While you read earlier messages, a disconnected watch no longer leaves the old task confirmation active. The transcript stays in place as live updates reconnect.
