---
"@lazysh/client": patch
---

fix(zellij): Jump To works when a pane runs a multiline command on older Zellij

On Zellij 0.45.1 and 0.46.0 a focused pane running a multiline command no longer makes Jump To refuse with an unreadable client list. Jump To still refuses when it cannot tell how many displays are attached, or when more than one is.
