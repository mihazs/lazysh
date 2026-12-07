---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): count shells Claude Code moves to the background itself

The Agent view showed fewer running shells than the Claude Code footer. A command that ran past its timeout, or that Claude Code backgrounded so a message could reach the agent, was never counted. It now counts as a running shell until it ends.
