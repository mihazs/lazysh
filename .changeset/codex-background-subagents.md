---
"@lazysh/agent": patch
---

feat(agent): keep a Codex row working while a sub-agent it launched still runs

A Codex session whose turn ended but whose sub-agent has not finished now reads as working, when its agent process is still alive.
