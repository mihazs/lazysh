---
"@lazysh/client": patch
---

fix(agents): recover a mirrored Claude draft without opening Terminal

When the exact editor text cannot be proved, a separately confirmed native action discards the current Claude editor while preserving the full Agent draft. Each clear step must prove the same normal editor and strictly shrinking visible content; a new Send is required after a verified empty editor.
