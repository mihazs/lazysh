---
"@lazysh/client": patch
---

fix(android): say when the native terminal skips a keyboard edit

With the native terminal engine, an edit that cannot be sent safely, such as a keyboard erasing an accented letter, did nothing and gave no sign. The terminal now shows the same "Keyboard edit skipped" review notice as xterm.js.
