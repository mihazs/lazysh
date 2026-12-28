---
"@lazysh/client": patch
---

fix(agents): send to Codex when its status line wraps or carries a warning

Codex 0.180.0 wraps its status line in a narrow pane, or once the thread title is added to it, and puts its warning count on the shortcuts row. lazysh did not recognise that footer as an idle editor, so Send refused, the first prompt of a new Codex pane included.
