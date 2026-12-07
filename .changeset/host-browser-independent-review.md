---
"@lazysh/client": patch
---

docs(browser): record the independent review of the host browser against its threat model

The review note names the reviewer and the commit, gives each threat-model row a verdict with its evidence, and lists what was not reviewed. It found no blocker; the one defect it found, that attaching missed a Chromium started with its own profile, is fixed separately.
