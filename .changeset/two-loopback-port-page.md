---
"@lazysh/client": patch
---

fix(auth): say why a host page that needs two localhost ports cannot open, and copy its address

A sign-in page that sits on a loopback port of the host and returns to another one failed after you allowed it. The banner now
names both ports and offers Copy address, and nothing is tunnelled.
