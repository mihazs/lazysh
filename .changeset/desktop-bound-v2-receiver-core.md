---
"@lazysh/notification-client": patch
---

chore(notifications): add the desktop side of the relay's second encrypted device

The client library can now enroll the desktop in the relay's second device slot with its own key pair, read UnifiedPush messages from the user's own ntfy topic and open the closed schema-v2 event (device, generation, 300-second window, replayed receipts). The app does not use it yet: there is no enrollment screen, so desktop notifications still come from Gotify or Apprise-to-ntfy. No default changes.
