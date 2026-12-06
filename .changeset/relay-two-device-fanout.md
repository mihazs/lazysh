---
"@lazysh/notification-service": major
---

feat(notifications)!: support a second encrypted Web Push device in the relay

Bound v2 and v3 relay events can be delivered independently to two enrolled devices. Revoking either device preserves the other; desktop enrollment is still being implemented.

The relay upgrades its SQLite device schema on startup. Older relay versions cannot safely use the upgraded database; keep a private, consistent pre-upgrade backup for rollback. Restoring it loses subsequent relay state.
