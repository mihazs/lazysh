---
"@lazysh/client": patch
---

fix(agents): show a long first prompt kept by New agent when the new agent has already reported

On tmux, the kept text now reaches the message box when Claude Code or Codex reports before the Agent view sees the new
pane. It was only listed under New agent before. Nothing is sent until you press Send.
