---
"@lazysh/client": patch
---

feat(terminal): keep xterm.js on a device whose GPU cannot draw a test frame

The native terminal probe now draws and reads back a tiny offscreen frame inside its 2 s budget. A driver that creates a device but cannot draw is refused, and Settings, Terminal engine shows why.
