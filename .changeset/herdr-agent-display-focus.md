---
"@lazysh/client": patch
---

fix(agents): follow the pane this Herdr terminal displays

Agent view follows the verified local display when it differs from Herdr's shared focus. If a verified display becomes unavailable, Agent view waits for another verified read. Stock Herdr continues to use shared focus.
