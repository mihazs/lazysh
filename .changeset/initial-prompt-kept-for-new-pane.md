---
"@lazysh/client": patch
---

feat(agents): keep a long first prompt for the new tmux agent pane instead of refusing it

A Claude Code or Codex prompt beyond the 2,000-byte launch argument no longer stops New agent on tmux. The complete text is saved on this device before the agent starts without it, then appears unsent in that pane's native editor and is sent only when you press Send. A launch whose reply is lost is not repeated, and unclaimed text is offered again in New agent. Herdr, Zellij, new terminals and rmux still show the argument limit.
