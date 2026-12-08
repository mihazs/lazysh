---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): open a Codex sub-agent in the terminal from its row in the Agent view

A Codex sub-agent row has Open in terminal: the companion types Codex's own `/subagents` list into the pane (tmux, Zellij or Herdr), moves to that sub-agent by the thread id the list prints, presses Enter, and says it opened only after reading the list again. It sends a closed set of keys, only to a pane that is at rest, and says why when it did not switch. `lazysh-agent open-codex-thread` is the new companion command.
