---
"@lazysh/client": patch
---

fix(agents): require explicit confirmation for risky dialog choices and focus Skip on updates

A repeated tap or number shortcut only keeps the warning open. The update card lists Skip first and focuses it without changing the agent’s own highlight; the installer is never marked as chosen.
