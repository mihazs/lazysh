---
"@lazysh/client": minor
---

feat(notifications): show agent follow-ups, blockers, interruptions and completions that happened between inbox polls

The Agent inbox now reads the host companion's event journal, so a question, a blocked approval, an interruption or a completion that a later state would have overwritten stays listed in order, with its own label and its own read state across restarts and reconnects. Updating the host companion is required; an older companion keeps the latest-session inbox for that host. The first read of a host adds no notification, and an entry older than 15 minutes is listed without one.
