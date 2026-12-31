---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): confirm long, multi-line and tabbed prompts that Claude Code records rewritten

A first prompt for a new Claude Code, or a long prompt, could be delivered and still stay in the composer as not confirmed. Claude Code wraps a long paste, turns tabs into four spaces and drops trailing whitespace; the app now sends the text the way Claude Code records it and recognizes the wrapper. Needs the updated companion on the host.
