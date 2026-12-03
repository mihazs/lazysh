---
"@lazysh/agent": minor
---

feat(agent): distinguish tmux server instances in reports

Linux lifecycle reports can include an opaque server-instance identity when the tmux process and socket can be verified. The field is omitted when that evidence is unavailable and contains no socket path or process ID.
