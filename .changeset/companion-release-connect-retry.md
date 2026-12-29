---
"@lazysh/client": patch
---

fix(companion): retry a failed connection to the release server before reporting it unavailable

Checking for, installing or updating the host companion no longer fails on one refused or reset connection to GitHub. A connection that was never established is tried twice more, after 250 ms and 1 s. TLS, redirect and release checks are unchanged.
