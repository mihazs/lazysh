---
"@lazysh/client": patch
---

fix(agents): recheck Codex approvals and questions before confirming a choice

Agent view confirms only if the approval still shows the same command and choices or the follow-up still shows the same page and options.
