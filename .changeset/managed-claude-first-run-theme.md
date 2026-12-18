---
"@lazysh/client": patch
---

fix(agents): choose Claude’s first-run theme in managed Herdr Agent view

Agent view can select a theme in a verified fresh Claude Code pane before the conversation exists. The running managed Herdr guard checks the complete screen and the current process before moving the highlight or confirming the choice.
