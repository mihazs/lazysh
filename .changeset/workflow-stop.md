---
"@lazysh/client": minor
---

feat(agents): stop a running Claude Code workflow from its detail view

The workflow explorer offers **Stop** while the run is going, for Claude Code in tmux. After you confirm, the app asks the agent to end the run with `TaskStop`, and the view shows it as stopped once Claude Code records that.

A run of more than 200 agents also shows its full agent count in the header. Update the host companion to get that.
