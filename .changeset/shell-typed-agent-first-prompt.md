---
"@lazysh/client": patch
---

fix(agents): send the first prompt to a Claude Code or Codex you typed into a tmux shell

An agent started at a shell prompt in tmux, with nothing reported yet, now shows the message box in the
Agent view and takes its first prompt, on Linux hosts. If that agent exits or is restarted in the same
shell, nothing is written to the new one.
