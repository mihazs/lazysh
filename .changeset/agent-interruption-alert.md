---
"@lazysh/agent": patch
---

fix(notifications): alert when an agent turn is interrupted or its attention type changes

A supported provider interruption (Claude Code, Codex, Grok Build, Cursor CLI) is now sent as needs-attention instead of a completed turn, and a change between specific waiting kinds (for example approval to question) queues a new push. Repeated generic notifications stay deduplicated. Host restarts and multiplexer loss are tracked separately.
