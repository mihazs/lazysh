---
"@lazysh/client": patch
---

fix(files): keep terminal path previews on the selected file

An older file read can no longer replace the current terminal path preview or show an error after a newer read succeeds. File actions and previews retain separate identities in the path sheet and Files view.
