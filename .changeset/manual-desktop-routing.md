---
"@lazysh/client": patch
---

fix(ci): run the desktop matrix for a desktop-only manual check

An explicit desktop area now selects the native desktop matrix without requesting the Android or Linux native jobs.
