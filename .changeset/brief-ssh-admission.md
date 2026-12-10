---
"@lazysh/client": patch
---

fix(ssh): tolerate brief contention when opening Agent View channels

A busy connection now waits up to one second for one of its existing channel-opening slots rather than rejecting immediately. Cancellation, the original deadline and the limit on unconfirmed channels still apply.
