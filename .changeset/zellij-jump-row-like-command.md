---
"@lazysh/client": patch
---

fix(zellij): Jump To works when a multiline command has a line that looks like a client

On Zellij 0.45.1 and 0.46.0 a pane command with a line shaped like a client row no longer counts as a second display. Jump To still refuses when more than one display is attached, or when the client list cannot be fully explained.
