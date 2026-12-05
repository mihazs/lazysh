---
"@lazysh/client": patch
---

feat(agents): show progress while New agent starts an agent

The New agent dialog shows a spinner while it prepares and runs the commands, and the Agent view shows "Starting <agent>..." under its header until the new agent reports, with Show terminal and Dismiss after 45 seconds.
