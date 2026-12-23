---
"@lazysh/client": patch
---

fix(a11y): read an open terminal as soon as a desktop screen reader is turned on

Turning VoiceOver on with Cmd+F5 left an open terminal unreadable until you switched to another app and back. The same applied to screen readers started by a shortcut on Windows and Linux.
