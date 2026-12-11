---
"@lazysh/client": patch
---

fix(agents): keep unavailable OpenCode requests in Agent view

Unsupported requests remain read-only. When the waiting request cannot be verified, its native dock shows a held status until the service can positively list the request; no terminal handoff or guessed approval.
