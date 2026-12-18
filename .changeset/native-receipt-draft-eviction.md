---
"@lazysh/client": patch
---

fix(agents): keep unresolved native transfer holds after draft expiry

Ordinary draft text and attachment retention stays unchanged. Retain only bounded transfer metadata after expiry or eviction until the existing verified settlement or deliberate recovery, preventing a second send and preserving newly typed text.
