---
"@lazysh/client": patch
---

fix(terminal): show that a native session has ended, and keep its grid sized to the pane

With the Native engine, the app did not receive the transport's notices: a session whose shell exited or whose connection dropped kept
looking connected, did not offer to reconnect, and answered a resize with "Session is disconnected" while the grid kept its old size.
The notice now arrives, and the ended session's last screen follows the pane, as with the xterm.js engine.
