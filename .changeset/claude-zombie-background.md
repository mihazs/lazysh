---
"@lazysh/agent": patch
---

fix(agent): keep Claude background work status accurate

On Linux, an unreaped exited process no longer keeps a Claude session marked working or delays its done notification.

Large recorded background-work counts no longer overflow when checking whether work remains; counts above the supported range are capped at the maximum.
