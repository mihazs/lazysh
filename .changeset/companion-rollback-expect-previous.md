---
"@lazysh/agent": minor
---

feat(companion): refuse a rollback when the kept previous companion is not the one the caller expected

`lazysh-agent update --rollback --expect-previous-sha256 HEX64` restores the kept previous companion only when it has exactly that SHA-256, checked under the installation lock. Otherwise it exits 31 (`previousChanged`) and replaces nothing, so a repeated or stale rollback request can no longer undo the previous rollback or restore a copy another update replaced. Without the flag nothing changes.
