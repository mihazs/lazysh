---
"@lazysh/client": patch
---

fix(agents): clear the receipt once a slash command's dialog is shown

A command that opens a dialog, such as `/status`, no longer leaves "Not in the conversation yet" under the message field after you close the dialog. Ordinary prompts keep their receipt until they appear in the conversation.
