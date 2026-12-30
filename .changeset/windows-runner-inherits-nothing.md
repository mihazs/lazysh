---
"@lazysh/agent": patch
---

fix(companion): keep a Windows update from holding the SSH command that started it

On a Windows host the background updater could be handed handles of the SSH command beside its standard streams, so the app's request timed out while the update ran. The updater now starts with none of them.
