---
"@lazysh/client": patch
---

fix(terminal): keep typed keys in order when native input is slow

Rapid typing in the WebView terminal batches nearby printable keys behind a slow native write. Control keys and paced sequences keep their order and separate delivery.
