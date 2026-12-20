---
"@lazysh/agent": patch
---

feat(agent): keep a Grok Build row working while a sub-agent or background command it launched still runs

A Grok Build session whose turn ended but whose sub-agent or background command has not finished now reads as working, when its agent process is still alive.
