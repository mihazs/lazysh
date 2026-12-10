---
"@lazysh/client": patch
---

fix(test): wait for the real Android share-history request after Refresh

The owned Android acceptance delays the history request and verifies its actual receipt, instead of treating the cached upload row as evidence that Refresh finished. No app or sharing-service defaults change.
