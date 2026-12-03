---
"@lazysh/client": patch
---

perf(agents): show the last known messages when you come back to an Agent view conversation

Coming back to a conversation (another agent or session and back, or after a reconnect) shows the last known messages at once, then replaces them with the host's answer. A status marks cached messages as potentially out of date until the refresh succeeds. Kept in memory only, at most 8 conversations of 100 messages, and dropped whenever app access changes.
