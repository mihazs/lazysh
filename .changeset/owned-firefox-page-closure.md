---
"@lazysh/agent": patch
---

test(browser): wait for delivered Firefox frames before exercising owned page closure

The cleanup regression explicitly requests closure after receiving the owned frames, retaining the exact PageClosed and session/process/profile cleanup assertions.
