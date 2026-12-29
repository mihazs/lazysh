---
"@lazysh/client": patch
---

fix(agents): keep typing responsive in a very large Agent view draft

The draft was checked from start to end several times on every keystroke. It is now checked once per change. With a draft of
several million characters, each keystroke is up to about three times faster. Reopening such a draft in WebKit can still take a
few seconds while the browser lays the text out.
