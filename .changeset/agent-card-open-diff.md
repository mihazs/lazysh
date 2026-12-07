---
"@lazysh/client": minor
---

feat(agents): open the change of a changed-file card in the Diff view

A file update card in the Agent view with an absolute path now has an "Open <path> in Diff" button. It switches to the Diff view, opens the file's repository and shows the file's unstaged change, its staged change when only that exists, or its text when it is untracked.
