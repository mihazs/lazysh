---
"@lazysh/client": patch
---

fix(rmux): say which rmux versions Sessions accepts and where Jump To works

The Limited notice no longer says Jump To and Chat input are unavailable for rmux altogether: they need an
rmux 0.11.0 session attached over SSH or Mosh. The unsupported-rmux notice now names wire versions 8 and 9.
