---
"@lazysh/client": patch
---

fix(test): retain the original native Agent view follow failure

Keep a bounded owned observation and the primary error when the WebDriver session disappears, without another driver read or changing the existing acceptance assertions.
