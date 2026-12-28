---
"@lazysh/client": patch
---

fix(terminal): VoiceOver no longer marks the native engine as failed

An open native session still moves to xterm.js when VoiceOver is on, and Settings no longer reports the native engine as broken afterwards.
