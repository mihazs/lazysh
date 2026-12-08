---
"@lazysh/client": patch
---

fix(agents): write the composer text into a Claude Code input box that is empty

A box emptied with Ctrl+U, or empty after the first turn, is now read as empty, so the Agent view writes the composer into it and mirrors it.
