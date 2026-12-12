---
"@lazysh/client": patch
---

fix(terminal): stop queued D-pad repeats when the hold changes

The Android native terminal drops a deferred repeat when the pointer returns to the center, changes direction, or releases. A repeat from an active hold still sends normally.
