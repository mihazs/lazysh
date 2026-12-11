---
"@lazysh/client": patch
---

test(zellij): require a readable client count before native workspace restore

The desktop acceptance fixture now uses the existing bounded read of the attached-client list. A temporarily empty response is not a client count: genuine zero, one and multiple-client observations keep their exact assertions.
