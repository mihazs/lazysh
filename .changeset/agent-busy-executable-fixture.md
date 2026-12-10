---
"@lazysh/agent": patch
---

test(agent): retry an owned setup executable only when exec reports busy

Keep native Linux acceptance deterministic without repeating a command that has started.
