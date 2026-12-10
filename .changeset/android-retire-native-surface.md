---
"@lazysh/client": patch
---

fix(android): retire native terminal surfaces when their renderer sessions end

A replaced WebView now releases the native surfaces of the retired cores as well as the cores themselves. Stopping and resuming the existing renderer still preserves its native session.
