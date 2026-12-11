---
"@lazysh/client": patch
---

test(android): distinguish the native PTY probe echo from an unreadable size reply

Owned terminal-session diagnostics classify visible probe output without sending the command again or logging terminal text.
