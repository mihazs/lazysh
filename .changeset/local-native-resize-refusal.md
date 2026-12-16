---
"@lazysh/client": patch
---

fix(terminal): recover native local terminal sizing after a full input queue

The next normal layout fit can restore the requested grid after the local terminal refused a resize before queuing it.
