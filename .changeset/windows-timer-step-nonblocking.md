---
"@lazysh/client": patch
---

fix(release): keep a failing Windows scheduled-task check from stopping releases

The hosted Windows runner cannot create the auto-update scheduled task yet (#3635), so that one check reports a warning instead of failing the release.
