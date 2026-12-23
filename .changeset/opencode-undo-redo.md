---
"@lazysh/client": minor
---

feat(agents): suggest /undo and /redo for OpenCode in the composer

Picking `/undo` or `/redo` sends it with no space after it, so OpenCode runs it instead of sending it to the model. The composer says that `/undo` also restores the files changed since that prompt.
