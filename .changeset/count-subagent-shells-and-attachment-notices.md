---
"@lazysh/agent": patch
---

fix(agents): count the shells and monitors a sub-agent starts, and end tasks whose notice arrived mid-turn

The Agent view showed `1 shell` and `1 monitor` where the Claude Code footer showed 4 and 4. Background shells and monitors that sub-agents start are now counted until they end, and a task whose completion notice arrived while a turn ran now ends. The companion needs this update; an older one keeps the old counts.
