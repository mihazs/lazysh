---
"@lazysh/client": minor
---

feat(agent): list files changed by perl -i, git apply, xargs, sh -c and find -exec

The "Files this command appears to have changed" list in the Agent view now also reads `perl -i`, the files of a `git apply` heredoc patch, and the command inside `sh -c`, `xargs` and `find -exec`. Files named only on stdin or by a patch file are still left out.
