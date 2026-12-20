---
"@lazysh/client": patch
---

feat(agents): show Grok Build updates of an unknown type as a "Not shown natively" line in the Agent view

A standard Grok Build session update the Agent view does not map no longer refuses the whole conversation: it shows as a muted line labelled with its type, and its payload stays private. Grok-specific events that could change the timeline still fail closed.
