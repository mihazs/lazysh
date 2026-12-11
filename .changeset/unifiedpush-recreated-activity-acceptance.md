---
"@lazysh/client": patch
---

test(android): verify live UnifiedPush dialogs after Activity recreation

The owned ntfy acceptance now opens both secure native dialogs against a new Activity, preserving registration, encrypted event delivery and cleanup checks.
