---
"@lazysh/client": patch
---

fix(agents): never send a second first prompt to the same new tmux agent

A tmux pane's new Claude Code or Codex process now takes one first prompt from any display or device. The unconfirmed prompt also follows the conversation when the agent reported while the app was closed. On tmux 3.4, reconnecting after the one-line refusal works again.
