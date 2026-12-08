---
"@lazysh/agent": patch
---

chore(agent): match a live agent process to a stored session report only when its PID, start time and owner still verify

The companion can now tell which stored sessions still belong to a live agent process of this host, revalidating at use. Nothing in the app shows it yet, and it grants no input or transcript access.
