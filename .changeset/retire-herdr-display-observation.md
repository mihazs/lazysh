---
"@lazysh/client": patch
---

fix(herdr): ignore late display reads after closing navigation

Reopening Herdr navigation keeps the last confirmed focus when the display guard is busy. If there is no confirmed focus, it uses the shared tree.
