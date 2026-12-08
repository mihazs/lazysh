---
"@lazysh/client": minor
---

feat(agents): write the Agent view composer text into the agent's input box on tmux

Text typed in the Agent view composer now goes into the input box of Claude Code or Codex on tmux, without Enter, once it has settled for about 600 ms, so continuing in the terminal starts from it. The box is emptied and read back first, text typed in the terminal since the last sync is never overwritten, and a draft with attachments, a dialog or a box that cannot be read exactly is skipped. Herdr and Zellij still mirror from the terminal only.
