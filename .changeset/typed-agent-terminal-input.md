---
"@lazysh/client": minor
---

feat(agents): send from the Agent view to an agent typed into a plain shell

With no tmux, Zellij or Herdr, type Claude Code or Codex into an SSH or local shell on a Linux host and the Agent view
opens its conversation and sends your message to that terminal, after the host proves the agent is in its foreground. Needs
the new companion. Claude Code appears after its first message typed in the terminal; `claude -p` and `codex exec` runs
get no input. Plain Mosh and ET shells are not covered.
