---
"@lazysh/client": patch
---
fix(notifications): open the right pane when another connected host has no companion

Tapping an Android notification fell back to the inbox whenever any connected host had no companion, or one too old to resolve events. Such a host is now skipped, so the event still opens on the host that raised it. A host that cannot be reached still leads to the inbox.
