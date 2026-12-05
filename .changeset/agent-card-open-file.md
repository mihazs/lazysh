---
"@lazysh/client": minor
---

feat(agents): open the file of a changed-file card in the Files view

A file update card in the Agent view now has an "Open <path> in Files" button when the path is absolute and the file was not deleted. It switches to Files, lists the file's folder and shows the file. Opening the change in the Diff view is not part of this change.
