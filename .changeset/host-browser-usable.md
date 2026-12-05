---
"@lazysh/client": patch
---

fix(browser): show the first page and a clear error when the host browser fails to load

The Host browser now loads the address it is given instead of staying on `about:blank`, and says why a page did not load (not found, refused, unreachable, certificate, too slow) with **Try again**. Without a page it says so instead of showing a blank view.
