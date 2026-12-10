---
"@lazysh/client": patch
---

fix(herdr): deliver native Agent view choices through the guarded picker

The managed Herdr guard now receives ordinary picker moves and Enter without the unsupported optional Space flag, so exact verified question choices can be answered in place.
