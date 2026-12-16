---
"@lazysh/client": patch
---

fix(terminal): preserve wrapped lines when copying the native screen

Copy screen keeps real line breaks and joins lines that only wrapped to fit the terminal.
