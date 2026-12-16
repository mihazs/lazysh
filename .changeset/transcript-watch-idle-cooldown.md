---
"@lazysh/agent": patch
---

fix(agents): resume live transcript updates promptly after quiet checks

After a costly history check cools down, an unchanged transcript returns to the normal watch interval. The companion still pauses after expensive checks and sends heartbeats during those waits.
