---
"@lazysh/client": patch
---

fix(test): reset owned Herdr history before Appium worker attempts

Establish the newest synthetic history tail for each worker, including retries, and retain bounded host evidence after a failure without changing the UI swipe acceptance verdict.
