---
"@lazysh/client": patch
---

fix(terminal): return from a stalled native handback after one drain interval

After output has moved to xterm.js, waiting for the old native terminal to close no longer adds a second drain interval. Cleanup can finish once the old terminal's lock becomes available.
