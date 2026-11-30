---
"@lazysh/agent": minor
---

feat(agent): report the current model and effort of a Claude Code session

The companion now sends `session.effort` for Claude Code, read from each reply's recorded effort, and keeps `session.model` and `session.effort` current right after `/model` or `/effort` in the terminal, before the next reply. The fields stay absent when the session records none. Older clients ignore them.
