---
"@lazysh/agent": minor
---

feat(agent): add `lazysh-agent models` to list the models Codex offers on a host

The new read-only command prints each listed Codex model with its description and supported effort levels from the agent's own cache, and answers a fixed reason where no list exists (Codex never ran, or Claude Code). It changes no model or effort yet.
