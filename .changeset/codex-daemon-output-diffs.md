---
"@lazysh/client": minor
---

feat(agents): show a running Codex command's output and pending file changes in the Agent view

When the Codex terminal uses the Codex app-server daemon, a command's card now shows its output while it runs, and a file change shows its diff as soon as Codex proposes it, also while it waits for approval in the terminal. It needs a host companion from this release on Linux or macOS. Without the daemon nothing changes.
