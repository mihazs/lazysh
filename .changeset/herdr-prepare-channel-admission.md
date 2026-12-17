---
"@lazysh/client": patch
---

fix(agents): recover guarded Herdr binding during brief SSH session pressure

Agent view can finish binding to the verified Herdr display when the SSH peer briefly refuses a channel for preparation. The composer keeps its draft and still requires an explicit Send.
