---
"@lazysh/client": patch
---

fix(agents): show a failed Grok Build command as failed in the conversation

A command that exited non-zero now draws a failed card with its exit code, as does any other call Grok Build records as failed. Update both the app and the companion.
