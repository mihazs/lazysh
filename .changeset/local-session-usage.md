---
"@lazysh/client": patch
---

fix(usage): follow the pane's agent and show the background collector in local sessions

In a local tmux or Herdr terminal the status bar kept showing the default account, and the usage page had no background collection status. Both now work on this device as they do on a host, through the local companion.
