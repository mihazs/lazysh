---
"@lazysh/client": patch
---

fix(agents): keep the new agent's message box, focus and caret while a host read fails

In a freshly started Claude Code or Codex pane (tmux or managed Herdr), one failed read of the report, the pane or the Herdr tree removed the message box while you were typing and rebuilt it on the next read. The box now stays where it is with Send held until the pane is read again, also right after the agent's first report.
