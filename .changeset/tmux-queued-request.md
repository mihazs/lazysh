---
"@lazysh/client": patch
---

fix(tmux): keep tab navigation working when one tmux read waits behind a slow one

On a slow link a tmux read that waited its turn could end the control connection, leaving the tab strip stale and Jump To unavailable until the terminal was attached again.
