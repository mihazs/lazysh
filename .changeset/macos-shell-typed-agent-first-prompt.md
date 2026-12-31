---
"@lazysh/client": patch
---

fix(agents): send the first prompt to an agent typed into a shell on a macOS tmux host

Claude Code or Codex typed at a shell prompt in a tmux pane of a Mac, with nothing reported yet, now gets the message box and its
one first prompt, as it already did on Linux hosts. No setting changes.
