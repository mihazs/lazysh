---
"@lazysh/client": patch
---

fix(agents): take only one first prompt for a new managed Herdr agent before it reports

Until a new Claude Code or Codex agent in a managed Herdr pane reports its session, the host now accepts one first prompt for it. A second send from another device, or after reattaching, is refused with nothing written and the draft is kept. Once the agent reports, it takes prompts as before.
