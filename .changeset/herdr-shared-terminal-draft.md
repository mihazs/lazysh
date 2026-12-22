---
"@lazysh/client": patch
---

feat(terminal): share the Terminal composer draft with the Agent composer of the same Herdr pane

A Herdr pane that runs one reported Claude Code or Codex conversation now opens the Terminal composer with that conversation's saved draft, saves edits under the same key and clears it once after a send. The Terminal send reads the pane again first, so a pane that moved on sends nothing.
