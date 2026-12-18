---
"@lazysh/client": minor
"@lazysh/agent": minor
---

feat(agent): show the run id, start time and resumed run in the workflow explorer

The workflow explorer now shows "Run <id> · Started <time of day>" under its header, and "Resumed from <run id>" for a workflow resumed from an earlier run. The companion sends the resumed run as `resumedFromRunId`; an older companion simply shows no resume row.
