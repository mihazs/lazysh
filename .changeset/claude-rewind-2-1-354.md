---
"@lazysh/client": patch
---

fix(agents): read Claude Code 2.1.354's rewind screens

Claude Code 2.1.354 changed the footers of its rewind picker and restore chooser and shows all restore options at once. The Agent view reads them again, on tmux and managed Herdr.
