---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(browser): explain when Chromium refuses to start sharing a page

The host browser viewer closes with a clear reason when Chromium rejects the current capture request, including after resuming.
