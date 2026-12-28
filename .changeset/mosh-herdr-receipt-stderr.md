---
"@lazysh/client": patch
---

fix(mosh): stop delayed SSH diagnostics from failing Herdr entry over Mosh

A Mosh connection that opens a guarded Herdr session no longer fails with "could not establish its selected display binding" when `mosh-server` writes its startup text after the launcher has exited.
