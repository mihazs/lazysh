---
"@lazysh/client": minor
---

feat(agents): list running Codex sessions that have no hook reports

On Linux hosts, a Codex session started in a terminal now appears on the Agents page without hooks, and goes away when
its process exits. Claude Code sessions started with another `CLAUDE_CONFIG_DIR` are now listed too. These rows are
listed unless Transcript discovery is off and offer no terminal input.
