---
"@lazysh/client": patch
---

fix(terminal): copy, select all and paste shortcuts work on the Native engine

With the Native engine (opt-in; Auto still uses xterm.js), Cmd+C, Ctrl+Insert and the Edit menu copy the selection, Cmd+A selects
the whole terminal on macOS and Ctrl+Shift+V pastes. A paste over 64 KiB now says it is too large instead of vanishing, and the
composer keeps its draft and sends no Enter. No default changes.
