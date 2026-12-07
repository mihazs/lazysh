---
"@lazysh/client": patch
---

feat(agents): show Gemini CLI messages of an unknown type as a "Not shown natively" line in the Agent view

A Gemini CLI session message the Agent view does not map is no longer dropped: it shows as a muted line labelled with its type that opens to the text the CLI marks for display. Its raw content stays private.
