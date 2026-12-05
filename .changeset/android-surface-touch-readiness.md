---
"@lazysh/client": patch
---

test(android): stabilize native surface touch acceptance

Wait for the owned window to accept input before checking both surface stacking orders.
