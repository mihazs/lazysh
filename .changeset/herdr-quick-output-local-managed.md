---
"@lazysh/client": minor
---

feat(agents): view quick command output from local and managed Herdr in the Agent view

**View output** now appears after a quick command on Herdr (before, only tmux showed it), and it also works for a local terminal on Linux and for an SSH session on the managed Herdr. It needs kernel 6.5 or newer where Herdr runs and a current companion. Herdr pane input on a connection that uses the managed Herdr now goes to that Herdr instead of the host's own.
