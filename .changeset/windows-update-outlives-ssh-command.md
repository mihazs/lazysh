---
"@lazysh/agent": patch
---

fix(companion): finish a Windows companion update after the SSH command that started it ends

Windows OpenSSH ends every process a command started once its channel closes, so an update triggered by a newer app
was stopped as soon as the app had its reply, and later connections were told it was interrupted. The updater now
leaves that job. The optional scheduled check starts the same way.

A host that already recorded such an interrupted update does not retry that version on its own; a newer app version
does.
