---
"@lazysh/client": patch
---

fix(agents): show a running workflow's tokens and tool calls in the Agent view

A running Claude Code workflow showed 0 tokens and 0 tool calls until it ended. Each agent's figures now come from
its own conversation file while the run is in progress. Update the host companion to get the fix.
