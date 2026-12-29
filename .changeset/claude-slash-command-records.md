---
"@lazysh/agent": patch
---

fix(agents): show Claude Code slash commands and their output in the Agent view

Claude Code records many slash commands (`/model`, `/resume`, `/fork`) and what they print as `system` records, which the conversation skipped. They now read like other commands: the command as typed, then its output on one line. Update the host companion to get this.
