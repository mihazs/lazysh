---
"@lazysh/client": patch
---

fix(agents): keep composer recovery and drafts in Agent view

A refused, unavailable or uncertain input no longer offers Stage or Open terminal. Reconnect checks the native connection without resending or mirroring the retained draft, and confirmed retries remain explicit. Unsupported transports keep an unsent native draft until input is verified.
