---
"@lazysh/client": patch
---

fix(zellij): verify the current tab before enabling Jump To

When Zellij reports one client but several current tabs, Jump To keeps the tab list visible and asks you to refresh before choosing a destination.
