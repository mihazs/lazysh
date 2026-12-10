---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(test): make desktop companion acceptance fixtures platform-aware

Run the same owned ACP JSON exchange on all supported desktop hosts, assert the existing browser ownership refusal where attestation is unsupported, and update the native discovery and Windows companion probe checks. No runtime defaults or guards change.
