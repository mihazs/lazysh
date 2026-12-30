---
"@lazysh/notification-service": patch
---

fix(notifications): resend the enrollment challenge when a distributor misses the first copy

A UnifiedPush distributor can hand out an endpoint before it listens on it, which left the connection
unconfirmed. The relay now resends the same encrypted challenge twice while it stays unconfirmed. Update
the notification relay to get this.
