---
"@lazysh/client": patch
---

fix(local): closing a local multiplexer terminal no longer types Enter and Ctrl-D into its pane

Closing a desktop terminal attached to tmux or rmux used to write a newline and the EOF character into the client, which forwarded them to the shell of its pane; the shell could exit and take the session with it. Closing now sends nothing and still stops the client. No default changes.
