---
"@lazysh/client": patch
---

fix(zellij): wait for confirmed pane focus before sending another key

Busy Zellij sessions may briefly return an empty pane or client list. Retry the read without changing focus; only send the next focus key after the same attached client reports movement.
