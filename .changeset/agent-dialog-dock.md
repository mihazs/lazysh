---
"@lazysh/client": minor
---

feat(agents): an agent's dialog takes the place of the Agent view message box until it is answered

While an agent has a question, a permission request or a list dialog open, the Agent view shows it where the message box was, as the CLI agents do, and hides the text field, attach, mode and Send until the dialog is answered, cancelled or closed. A question shows its page as "2 of 3", its options as large numbered rows (keys 1 to 9 choose), checkboxes for a multi-select and an Other… answer for Claude Code. Request stop stays in the dialog, and the message box returns with its draft and focus.
