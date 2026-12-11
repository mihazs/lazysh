---
"@lazysh/client": patch
---

test(zellij): distinguish a missing SSH session from a zero-client Android fixture

A failed owned native Zellij case now records bounded client-list outcomes from both fixture and SSH routes after the test. Jump To behavior and validation are unchanged.
