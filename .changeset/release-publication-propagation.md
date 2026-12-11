---
"@lazysh/client": patch
---

fix(release): allow more time for public asset propagation before verifying Herdr

The post-publication check now allows a bounded two-minute backoff per public resource and identifies a persistent failure by its public path and attempt count. Asset, digest and source identity checks remain unchanged.
