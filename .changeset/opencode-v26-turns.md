---
"@lazysh/client": patch
"@lazysh/agent": patch
---

fix(opencode): show OpenCode 2.6 sessions on the Agents page again

The OpenCode plugin now reports working, done and the session title for OpenCode 2.6, which sends different events than earlier releases. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.
