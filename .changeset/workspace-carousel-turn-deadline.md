---
"@lazysh/client": patch
---

fix(workspaces): recover a workspace tools page when scrolling stops early

Workspace tools rechecks the final scroll position when an interrupted page turn reaches its existing deadline, so a partial scroll does not leave two pages visible.
