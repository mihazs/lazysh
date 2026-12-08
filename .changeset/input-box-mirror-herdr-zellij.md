---
"@lazysh/client": minor
---

feat(agents): write the Agent view composer text into the agent's input box in Herdr and Zellij

Text typed in the Agent view composer now goes into the input box of Claude Code or Codex in a Herdr or Zellij pane too, without Enter, once it has settled for about 600 ms, as it already did on tmux. The box is emptied with Ctrl+U and read back first, text typed in the terminal since the last sync is never overwritten, and a pane that no longer shows the agent gets nothing. A guarded Herdr terminal uses Herdr's own pane-checked commands for this, and a draft over 4096 bytes stays in the composer.
