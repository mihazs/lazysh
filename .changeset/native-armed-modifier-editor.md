---
"@lazysh/client": patch
---

fix(android): drop a letter from the native keyboard editor after an armed Ctrl or Alt rewrites it

On the native terminal engine the keyboard no longer keeps the typed letter, so a later Backspace or correction cannot erase text that the shell never received from it.
