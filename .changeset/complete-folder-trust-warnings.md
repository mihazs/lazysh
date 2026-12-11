---
"@lazysh/client": patch
---

fix(agents): show complete first-run folder trust warnings even when the dialog wraps

Agent view keeps pre-approved Claude Code permissions and Codex repository-root warnings visible before the first conversation, and asks for explicit confirmation before trusting. A clipped or unfamiliar prompt remains read-only.
