---
"@lazysh/companion-release": patch
---

fix(test): start the owned companion release server from an async test

The fake HTTPS server used by Windows installation acceptance can now start inside an existing Tokio runtime. No production transport or release defaults change.
