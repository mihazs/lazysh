---
"@lazysh/agent": patch
---

feat(agent): keep an OpenCode row working while a background task it launched still runs

An OpenCode session whose turn ended but whose background task has not finished now reads as working, when its agent process is still alive.
