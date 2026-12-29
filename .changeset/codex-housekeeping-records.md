---
"@lazysh/agent": patch
---

fix(agents): stop showing Codex housekeeping records in the Agent view

Codex 0.180.0 writes its world state, applied thread settings and token usage after model replies. The Agent view no longer
shows a line for each of these records. Records of a type it does not know are still shown as a labelled line.
