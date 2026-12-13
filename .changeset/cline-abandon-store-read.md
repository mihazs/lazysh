---
"@lazysh/client": patch
---

fix(account-usage): stop Windows Cline store work after the deadline

When an expired Windows Cline store read returns from its current filesystem operation, it skips the remaining operations and frees its reader slot. Cancelling an operation already in progress still depends on Windows.
