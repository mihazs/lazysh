---
"@lazysh/client": minor
---

feat(agents): show a Codex reply in the Agent view while it is being written

When the Codex terminal uses the Codex app-server daemon, the Agent view now shows the reply as it grows instead of only after Codex records it. It needs the daemon to be running and a host companion from this release on Linux or macOS. The companion only reads: approvals and questions are still answered as before, and without the daemon nothing changes.
