---
"@lazysh/client": patch
---

fix(android): move with the number pad while NumLock is off on the native terminal

On a hardware keyboard with NumLock off, the number pad's arrows, Home, End, Page Up, Page Down, Insert and Delete did nothing when the native terminal engine was selected. They now reach the program as those keys.
