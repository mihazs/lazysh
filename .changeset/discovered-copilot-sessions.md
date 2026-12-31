---
"@lazysh/client": minor
---

feat(agents): list running Copilot CLI sessions that have no hook reports

On Linux hosts, a GitHub Copilot CLI session started in a terminal now appears on the Agents page without hooks, shows
when it waits for an approval or an answer, and goes away when its process exits. These rows are listed unless
Transcript discovery is off and offer no terminal input.
