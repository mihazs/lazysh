---
"@lazysh/client": minor
---

feat(notifications): receive the relay's encrypted Web Push events on the desktop as its second device

In Preferences, Notifications, **Remote notifications on this computer** has a new server choice, **Encrypted Web Push (second device of the relay)**. Enter your ntfy address and topic, the relay address and a single-use add-device capability: the app creates its own key pair, enrolls it beside the phone, then shows the same generic "needs you" notification for each new event it can open. Off by default and opt-in like the Gotify and ntfy receivers.

Pause stops every request and keeps the device enrolled; Remove from this computer also revokes the device at the relay (the phone keeps receiving). The key pair and relay credential are kept in the credential store. Replay state is kept in memory only, so after a restart the first reading is a baseline. Existing Gotify and ntfy settings are unchanged.
