---
"@lazysh/client": patch
---

fix(terminal): scroll less, man and vim by wheel or swipe on the Native engine

Where the screen has no history, such as the alternate screen, and the program takes no mouse reports, the wheel and a finger swipe now send arrow keys, as under xterm.js. Alt makes them five times as fast and Shift sends nothing.
