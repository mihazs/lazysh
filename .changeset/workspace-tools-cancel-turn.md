---
"@lazysh/client": patch
---

fix(workspaces): keep the latest Workspace tools page selection

Reselecting the page that is still visible cancels an earlier smooth turn before it can move the carousel away again.
