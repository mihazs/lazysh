---
"@lazysh/client": patch
---

fix(terminal): open printed links containing supplementary Unicode characters

Paths and URLs containing emoji or supplementary CJK characters keep their exact touch and mouse ranges, including across wrapped lines.
