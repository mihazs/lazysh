---
"@lazysh/client": patch
---

fix(mosh): keep delayed SSH diagnostics out of private attachment receipts

Ordinary, tmux and rmux Mosh entry can complete when stderr arrives after the launcher exits and before the child's receipt.
