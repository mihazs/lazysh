---
"@lazysh/client": patch
---

test(agents): wait for a verified prompt receipt before checking paged history

The acceptance test distinguishes cached message paint from a newly verified transcript receipt, and still checks that an older duplicate prompt never advances the current receipt frontier.
