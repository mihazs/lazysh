---
"@lazysh/client": patch
---

fix(companion): preserve install exit codes over Windows PowerShell SSH

The host probe detects when the default shell collapses child exit codes to 1. In that case the command explicitly returns the child code, so a missing companion and a verified download refusal are no longer mistaken for a broken installer.
