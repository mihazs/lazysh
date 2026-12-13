---
"@lazysh/client": patch
---

fix(terminal): keep the file from the most recent path tap

A slower host check from an earlier tap can no longer replace the file selected by a newer tap in the native or xterm terminal.
