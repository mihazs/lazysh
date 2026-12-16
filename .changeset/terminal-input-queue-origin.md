---
"@lazysh/client": patch
---

fix(terminal): distinguish renderer and native terminal input queue refusals in diagnostics

Input refused by the renderer before reaching the native queue now appears as `renderer-queue-full` in the terminal input diagnostic.
