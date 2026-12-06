---
"@lazysh/client": patch
---

fix(agents): stop the dialog check when its screen is uncertain

The development-host drift check stops before the next command if it cannot recognize a screen or close a dialog. Unattended scheduling still needs proof that a command cannot become a model prompt.
