---
"@lazysh/agent": minor
---

feat(agents): discover running agent processes on macOS and Windows hosts

The companion's snapshot now lists same-user agent processes on macOS and Windows, recognized by exact executable name with a process id and start time. Discovery never reads arguments or environment, so an agent run as a `node` or `bun` script is still found only on Linux.
