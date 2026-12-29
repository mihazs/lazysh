---
"@lazysh/client": minor
---

feat(agents): show a running Codex command, plan and reasoning summary in the Agent view

When the Codex terminal uses the Codex app-server daemon, a command now appears as soon as it starts instead of after it ends, and a proposed plan and the reasoning summary grow while Codex writes them. It needs a host companion from this release on Linux or macOS. A running command's output is not shown until it ends, and without the daemon nothing changes.
