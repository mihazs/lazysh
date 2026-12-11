---
"@lazysh/client": patch
---

fix(test): keep Zellij lifecycle assertions on readable state snapshots

The existing real Zellij acceptance retains its exact pane and tab assertions without redundant one-shot reads on a busy runner. No user-facing terminal behavior changes.
