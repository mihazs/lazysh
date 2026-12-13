---
"@lazysh/client": patch
---

fix(agents): skip Codex's first-run update from a managed Herdr Agent view

Tap Skip before there is a conversation when the managed Herdr host supports it. The guard verifies the foreground agent and complete update dialog before sending Escape.
