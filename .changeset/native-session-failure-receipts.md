---
"@lazysh/client": patch
---

test(android): retain native grid and editor input failure evidence

Record the exact stage, keyboard inset, content padding, WebView, native surface and core grid if a resize fails. Record native editor text and Enter admission without contents, and never press Enter after a refused text commit. No product behavior or existing acceptance deadline is changed.
