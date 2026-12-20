---
"@lazysh/client": patch
---

feat(agents): say when Claude's own editor holds a long draft that is partly hidden

The Agent view composer no longer stays silent when Claude Code's input box has outgrown its rows. It leaves that draft untouched, writes nothing into it, and says so under the field; Send still checks the whole draft before sending.
