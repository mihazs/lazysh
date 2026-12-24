---
"@lazysh/client": patch
---

fix(agents): keep an Antigravity conversation open when the agent reports changes between turns

A command list, mode or usage update sent after a turn, or a vendor extension message, no longer ends the conversation. Update the host companion to get the fix.
