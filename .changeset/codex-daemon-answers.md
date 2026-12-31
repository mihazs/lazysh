---
"@lazysh/client": minor
---

feat(agents): answer Codex approvals and questions from the Agent view through its app-server daemon

When the Codex terminal uses the Codex app-server daemon, the Agent view shows the command or file change it wants approved, or the question it asks, and answers that exact request without typing into the terminal, on tmux, Herdr and Zellij. A request already answered or changed is refused, and Stop on the card interrupts that turn. It needs a host companion from this release on Linux or macOS. Without the daemon nothing changes.
