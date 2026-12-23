---
"@lazysh/client": patch
---

fix(agents): say a question was declined or timed out instead of showing the agent's internal note

When you declined a Claude Code question, or did not answer it in time, the answered card in the Agent view showed the
instructions Claude Code writes for its agent. It now says which of the two happened, and keeps any reply you gave.
