---
"@lazysh/client": patch
---

feat(terminal): keep the terminal readable by Narrator and NVDA on Windows

New sessions use xterm.js while Narrator or another Windows screen reader is running, even if Native is chosen and in-app announcements are off.
