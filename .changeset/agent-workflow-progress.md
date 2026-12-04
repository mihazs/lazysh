---
"@lazysh/client": minor
---

feat(agents): show a running workflow's progress bar and explore its phases and agents

The Agent view shows a one-line progress strip above the composer while a Claude Code workflow runs: its name, running phase, a bar with one segment per phase, agents finished and elapsed time. Tapping it opens an explorer with All, Running and Failed filters, folded phases and each agent's state, tool calls, tokens and last line, with Open conversation and a way back.
