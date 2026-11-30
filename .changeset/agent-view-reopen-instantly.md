---
"@lazysh/client": patch
---

perf(agents): show the last known messages when you come back to an Agent view conversation

Coming back to a conversation (another agent or session and back, or after a reconnect) shows the last known messages at once, then replaces them with the host's answer. Kept in memory only, at most 8 conversations of 100 messages, and dropped when the app locks.
