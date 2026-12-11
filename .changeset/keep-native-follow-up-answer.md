---
"@lazysh/client": patch
---

fix(agents): preserve the full draft of a typed dialog answer

The native field keeps the whole answer, including a large paste. It explains the existing typed-action limit before sending anything instead of cutting off the answer.
