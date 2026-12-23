---
"@lazysh/client": minor
---

feat(agents): say when a host cannot check which agent processes are running

The Agents page, on one host and on all hosts, now shows a line when the host companion reports that process discovery is unsupported or unavailable, instead of silently leaving every report without the Live process label.
