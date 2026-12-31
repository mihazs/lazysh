---
"@lazysh/client": patch
---

fix(desktop): local terminals show large output without stalling

Output from a local terminal was handed on about one small read every 10 ms when it arrived faster than it was drawn,
most visibly on macOS.
