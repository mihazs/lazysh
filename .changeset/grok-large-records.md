---
"@lazysh/client": patch
---

fix(agents): keep a Grok Build conversation readable when one record is over 256 KiB

A large reply, thought, tool call or tool result is shown shortened and the rest of the conversation stays readable. Update the host companion to get the fix.
