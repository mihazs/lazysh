---
"@lazysh/client": minor
---

feat(agents): mirror the agent's input box with the Agent view composer

Text typed in the input box of Claude Code or Codex now appears in the Agent view composer, with the caret at its end, so a message started in the terminal can be continued there. Text typed in the composer is never overwritten, and a box that cannot be read exactly (a dialog, a pasted-text token) is skipped. Works on tmux, Herdr and Zellij; the other direction follows.
