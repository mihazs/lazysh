---
"@lazysh/client": patch
---

fix(android): use app shortcuts from a hardware keyboard on the native terminal

With the Native terminal engine, hardware shortcuts such as Ctrl+Shift+P, A, W and F went to the program instead of the app.
Shift+PageUp and Shift+PageDown now scroll the history, and the toolbar's Ctrl and Alt apply to hardware keys.
