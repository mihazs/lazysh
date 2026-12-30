---
"@lazysh/client": patch
---

fix(desktop): find agents on the login PATH in WSL tmux, Zellij and Herdr sessions

**New agent** in a multiplexer session of a WSL target now lists and starts an agent installed in `~/.local/bin`, such
as Claude Code from its native installer. Changed default: these sessions' agent panes, and every Herdr workspace or
tab lazysh creates in a distribution, now start with the `PATH` of the login shell (`/etc/profile` and `~/.profile`).
