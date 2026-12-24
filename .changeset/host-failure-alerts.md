---
"@lazysh/client": minor
"@lazysh/agent": minor
---

feat(notifications): show host restarts, lost multiplexers and failed turns as their own alerts

The Android app now displays the relay's host-restart and multiplexer-failure pushes, which it silently dropped, and a tap opens a connection to that host. The Activity inbox lists both host events and labels a turn that ended in a provider error as failed instead of blocked. A lost tmux server is now also reported from a Mosh display, and after the tab that opened the connection is closed. Update the host companion to get the new inbox entries.
