---
"@lazysh/client": patch
---

test(rmux): drive Jump To on a real rmux 0.11 session in the Linux native GUI

Test-only, no user-facing change. The Linux GUI suite attaches an owned rmux 0.11.0 session through Browse rmux sessions, jumps to its second window, closes the tab and checks that the session and both panes survive with no client attached.
