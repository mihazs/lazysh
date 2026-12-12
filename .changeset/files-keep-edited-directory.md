---
"@lazysh/client": patch
---

fix(files): keep the directory path you type while a listing loads

A completed listing still updates the visible files. It preserves directory path edits made while the request was in flight.
