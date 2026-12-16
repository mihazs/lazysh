---
"@lazysh/client": patch
---

fix(android): preserve reset preferences across an immediate restart

Android commits preferences before applying them and reads the committed settings on startup. Existing preferences are carried forward.
