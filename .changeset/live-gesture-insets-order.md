---
"@lazysh/client": patch
---

fix(gestures): keep the latest Android system gesture zones during startup

The initial inset reply can no longer restore old edge and Home bands after Android has reported the current gesture zones.
