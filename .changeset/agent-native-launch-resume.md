---
"@lazysh/client": patch
---

fix(agents): review start and resume natively without staging commands

Starting a new agent or resuming earlier history uses a reviewed multiplexer launch or a new child session that opens in Agent view. The original pane is untouched. Contexts without a native launcher show read-only review instead of staging commands in Terminal.
