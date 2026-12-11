---
"@lazysh/client": patch
---

test(herdr): verify desktop draft recovery when a stock Herdr server is replaced

Exercise a confirmed send against a replacement server with the same pane ID. The old confirmation is retired, the draft stays in Chat, and neither server receives the draft. No default or runtime behavior changes.
