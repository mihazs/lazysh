---
"@lazysh/client": minor
---

feat(agents): show the Agent view in local terminals whose target runs the companion

A local terminal now has the Terminal | Agent switch, Both on wide desktop and the remembered choice, like an SSH session. In a local tmux terminal only the reports of the server it is attached to are shown, checked against that server's live identity (Linux), so a second tmux server with the same label and pane id cannot supply them. Plain PTY and Zellij follow the remote rules, and confirmed input still goes through the guarded local tmux and Herdr paths. The local launcher choices, Windows and macOS identity checks are still to come.
