---
"@lazysh/client": patch
---

test(multiplexers): focus the exact pane of a hook in real tmux, rmux and Zellij panes from a tap over owned OpenSSH

The owned OpenSSH suite now also runs a companion hook inside a pane of a named-server tmux, an rmux and a Zellij, checks that the client's board lists that pane with its server, and that the tap the app makes for the row moves each multiplexer's own focus to exactly that pane. No default or behaviour changes.
