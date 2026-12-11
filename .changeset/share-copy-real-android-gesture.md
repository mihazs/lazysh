---
"@lazysh/client": patch
---

test(android): exercise Share link copy with an actual focused user gesture

The owned share-service acceptance now taps its exact visible Copy button and verifies a trusted, active, focused browser click before checking the system clipboard and the existing recipient/service receipts. A synthetic WebView click is not accepted as physical input.
