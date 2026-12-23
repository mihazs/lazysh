---
"@lazysh/client": patch
---

fix(agents): let managed Herdr folder trust be answered from the Agent view

On a managed Herdr, the folder-trust card of a new Claude Code or Codex pane stayed disabled with "This connection cannot safely answer the folder-trust request yet": the card asked the host for the pane while the message box was still being prepared, and was refused as busy. It now waits for that preparation to be released.
