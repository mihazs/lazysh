---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): show dynamic workflows that were already running when the Agent view opened, in one badge

The Agent view listed no background work that was launched before the newest part of a Claude Code conversation over 16 MiB, so a workflow already running when you opened it was missing. The companion now keeps what those older records started, ended or stopped. All dynamic workflows are one **N workflows** badge in the status chip row, with a dot while one runs and the elapsed time of the longest run. Tapping it lists them under the row (state, phase, agents finished, elapsed time), and tapping one opens its explorer. The progress strip above the chips is gone, and the **N running** toggle no longer counts or lists workflows.
