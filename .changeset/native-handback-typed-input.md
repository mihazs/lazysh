---
"@lazysh/client": patch
---

fix(terminal): keep input typed just before switching to xterm.js

Input still on its way to the native terminal now reaches the program before the session switches, and the switch no longer shows "The session has no native core to draw". If the native terminal has stopped answering, the switch goes ahead after 5 seconds.
