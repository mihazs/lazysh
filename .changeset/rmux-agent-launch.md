---
"@lazysh/client": patch
---

feat(rmux): accept an rmux entry in the agent launch primitive

A confirmed plan checks the agent, optionally creates a Git worktree and starts the agent's literal argv in a new rmux window of the attached session, returning the new pane's ID (#1679). Backend only: the Agent view's New agent flow does not offer rmux yet, and no defaults change.
