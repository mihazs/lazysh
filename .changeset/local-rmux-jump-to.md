---
"@lazysh/client": patch
---

feat(rmux): show Jump To for a local rmux 0.11.0 session on Linux

A local rmux session attached on this device now gets the same Jump To navigation as a remote one when its capability record is the qualified 0.11.0 release. Any other rmux version stays an ordinary terminal, and the control client always runs rmux itself, never a tmux server with the same label.
