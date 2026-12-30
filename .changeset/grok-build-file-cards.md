---
"@lazysh/client": patch
"@lazysh/agent": patch
---

fix(agents): show new files and shell deletes and renames in Grok Build conversations

A file Grok Build created was labelled as edited, and files it deleted or renamed with a command drew no file list. The card now says created, and a command that succeeded lists the files it changed. Update both the app and the companion.
