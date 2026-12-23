---
"@lazysh/client": patch
---

fix(terminal): keep the grid the size of its pane after a lost resize

A size the app could not send (app locked) or a busy local terminal refused is sent again instead of being forgotten. On Android the native terminal now sizes its cells with the same display density the page uses to size the grid.
