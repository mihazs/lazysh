---
"@lazysh/client": patch
---

fix(ci): wait for focus restoration in the browser-data confirmation test

Client tests wait for focus to return after clearing browser data and for the permission-mode button to become enabled before clicking it again.
