---
"@lazysh/client": minor
---

feat(agents): send from the Agent view to an agent New agent started without a multiplexer

Over SSH and in local sessions on a Linux host, Claude Code and Codex prompts now go to the agent's own terminal once the
host proves the agent is in its foreground. Otherwise nothing is sent and the draft is kept. Agents typed into a shell by
hand still have no Send.
