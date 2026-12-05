---
"@lazysh/client": minor
---

feat(agents): run a command in a new terminal tab from the Agent view composer

A Terminal button beside the paperclip opens a one-line command panel. It creates a tmux window, Herdr tab or Zellij tab in the agent's folder and runs the command there, without leaving the Agent view or touching the draft. Show terminal selects the new tab.
