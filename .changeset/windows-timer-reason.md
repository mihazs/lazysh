---
"@lazysh/client": patch
---

fix(agent): report why Windows refuses to create the auto-update scheduled task

When `auto-update enable` fails on Windows, the companion now prints the exit code and message of `schtasks /Create` before `timerFailed`, and releases the temporary task file before `schtasks` reads it. Exit codes and the task definition are unchanged.
