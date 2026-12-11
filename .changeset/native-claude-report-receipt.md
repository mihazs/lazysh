---
"@lazysh/client": patch
---

test(agents): retain Claude fixture hook exit status when native conversation follow fails

The bounded synthetic receipt distinguishes a failed hook invocation from a successful invocation whose conversation did not appear. It does not retain hook payloads or change product behavior.
