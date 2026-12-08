---
"@lazysh/client": minor
---

feat(agents): answer OpenCode's modals (update, models, connect, sessions, themes, agents) from the Agent view

OpenCode 2.3.2 marks the highlighted row of its modals by background colour alone, so the Agent view could not tell which row was selected and left them in the terminal. On a tmux pane in the xterm.js terminal it now reads the highlight from the cell colours and shows Update available (Skip and Update), Select model, Connect an integration, Sessions, Themes, Select agent and Help as a card you can tap. It moves the highlight with the arrows, reads it back, then presses Enter. Update never shows as chosen, says that it installs a new version and asks you to confirm first. A screen read without styles, such as Herdr or Zellij, or a modal with nothing to select (MCP servers with none) keeps the banner and **Show terminal**.
