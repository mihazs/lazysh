---
"@lazysh/agent": patch
---

fix(test): check pinned Firefox capture quality after the resumed viewport

The owned static-page test now distinguishes in-flight pre-pause captures from resumed captures, while retaining exact data-saver quality and idle assertions. No production defaults change.
