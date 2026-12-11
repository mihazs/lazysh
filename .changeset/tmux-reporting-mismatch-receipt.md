---
"@lazysh/client": patch
---

test(tmux): retain the exact class of a reporting-fixture submission mismatch

A failed owned tmux prompt replay now names only bounded match counts, expected prompt positions, and readiness/hold transition counts. The exact delivery, key, pane and lifecycle assertions are unchanged; this retains evidence without exposing input.
