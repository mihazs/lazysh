---
"@lazysh/client": patch
---

feat(agents): show a workflow's live elapsed time from its own start in the Agent view

A running workflow with a progress tree now shows how long it has run, counted from the workflow's own start and updated every second. A done, failed or stopped workflow keeps the time it ended at.
