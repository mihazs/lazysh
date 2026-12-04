---
"@lazysh/client": patch
---

fix(terminal): answer the native handback even when the terminal core is busy

Switching a native terminal to xterm.js no longer waits on the core's screen lock, so the switch completes instead of leaving the native surface in place.
