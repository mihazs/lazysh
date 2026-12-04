---
"@lazysh/client": patch
---

fix(ci): bind Herdr artifact receipts in the Android job that uses them

Shared Android instrumentation steps validate without requiring unrelated jobs to build Herdr.
