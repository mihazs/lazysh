---
"@lazysh/client": patch
---

fix(herdr): drop a prepared input when a local Herdr view is switched or closed

On the desktop, focusing or closing a workspace, tab, pane or agent in a guarded local Herdr
session now retires the input turn bound to the old view, as an SSH session already did.
