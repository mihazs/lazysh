---
"@lazysh/client": patch
---

fix(ci): retry transient pinned rmux fixture downloads

The shared fixture retries transient HTTP failures at most twice, retaining HTTPS, size limits, exact digest and wire-version verification.
