---
"@lazysh/agent": patch
---

fix(agent): detect Windows update tasks that point to a different executable

The timer reports a changed command even when its path begins with the original executable path. The release candidate is checked against the real Windows task scheduler on an isolated runner.
