---
"@lazysh/client": patch
---

feat(agents): show Codex records of an unknown type as a "Not shown natively" line in the Agent view

A Codex session record or event the Agent view does not map is no longer dropped: it shows as a muted line labelled with its type. Its payload stays private, and Codex's own housekeeping records (token counts, turn settings, streaming deltas) stay hidden.
