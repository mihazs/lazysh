---
"@lazysh/agent": patch
---

fix(companion): do not answer a just finished update as interrupted

An app that asked about a companion update at the moment it finished could be told it had been interrupted. The reply now carries the outcome the update recorded.
