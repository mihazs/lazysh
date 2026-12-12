---
"@lazysh/client": patch
---

fix(android): reject keyboard input from a detached native terminal editor

Retire the old editor's input connections when its view is replaced so delayed keyboard callbacks cannot type into the session.
