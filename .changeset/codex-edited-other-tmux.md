---
"@lazysh/client": minor
---

feat(agents): edit an existing Codex custom answer natively on tmux

Recognize a verified single-line edited Other answer, move its caret to the end before clearing or submitting, and retain the question in Agent view. Unknown focus or wrapped values remain read-only; no generic choice key or automatic retry is sent.
