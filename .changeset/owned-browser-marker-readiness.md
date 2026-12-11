---
"@lazysh/agent": patch
---

fix(test): allow real browser startup before validating its debug marker

The owned browser attach fixture uses the real startup budget and reports an exited child, missing marker or incomplete marker without changing endpoint validation or attachment behavior.
