---
"@lazysh/agent": patch
---

fix(agent): stop treating exited Claude processes as active background work

On Linux, an unreaped exited process no longer keeps a Claude session marked working or delays its done notification.
