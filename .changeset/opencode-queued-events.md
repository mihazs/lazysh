---
"@lazysh/agent": patch
---

fix(agents): preserve queued OpenCode questions and completions

Keep actionable lifecycle reports ordered while the companion processes earlier events. The plugin still bounds its in-memory queue and may drop reports during overload or shutdown.
