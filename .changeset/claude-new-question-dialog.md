---
"@lazysh/client": patch
---

fix(agents): follow Claude Code's new question dialog in the Agent view

Claude Code 2.1.354 draws `AskUserQuestion` with a new header, footer and review page. The question card
follows its pages again, so answering several questions no longer stops after the first one. On Zellij,
a question behind a status report that stays on working is now shown after 10 seconds, read-only until
the agent reports that it is waiting.
