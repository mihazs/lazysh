---
"@lazysh/client": patch
---

fix(terminal): clear leftover rows below the native terminal when its grid shrinks

With the native terminal engine, part of an older screen could stay visible below or beside the terminal after its grid got smaller.
