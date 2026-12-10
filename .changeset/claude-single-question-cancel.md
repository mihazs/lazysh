---
"@lazysh/client": minor
---

feat(agents): cancel a single Claude Code question from the Agent view

The question card checks the exact live header, question and Escape footer before cancellation, including wrapped footers. After the one guarded Escape, further answers remain disabled.
