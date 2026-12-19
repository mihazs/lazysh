---
"@lazysh/client": patch
---

fix(agents): keep a long first prompt for a new managed Herdr agent and open its native trust dialog

On a managed Herdr, a Claude Code or Codex prompt too long for the launch argument, or over several lines, no longer stops New agent. The agent starts without it, the complete text is saved on this device for exactly that pane and terminal, and it appears unsent in the conversation when the agent reports its session. Nothing is sent until you press Send. A blank Claude Code or Codex start that waits for folder trust or login no longer shows "agent_not_ready" with the launcher left open: the new pane opens and its native dialog card answers the choice. Stock Herdr, Zellij, new terminals and rmux still show the argument limit.
