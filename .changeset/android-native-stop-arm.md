---
"@lazysh/client": patch
---

test(android): wait for the live Agent view Stop control to settle before touch

The packaged Android test now uses a stable hit target for the first Stop touch, within its existing readiness deadline. It still requires a separate native confirmation, interruption, and exact host receipts; app behavior is unchanged.
