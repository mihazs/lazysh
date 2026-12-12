---
"@lazysh/client": patch
---

fix(terminal): stop queued D-pad repeats when the hold changes

The terminal drops a repeat waiting on the Android input surface or native admission when the pointer returns to center, changes direction, or releases. A repeat from an active hold still sends normally.
