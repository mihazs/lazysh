---
"@lazysh/client": patch
---

fix(agents): keep sent text out of the Agent view draft

Ignore old terminal editor text while the pane redraws after a confirmed send. Resume mirroring when the pane clears or shows new text.
