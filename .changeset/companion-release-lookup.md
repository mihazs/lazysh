---
"@lazysh/client": patch
---

fix(companion): identify connection failures during release lookup

When this device cannot reach the companion release server, the installer
reports a connection failure. The installation diagnostic records whether the
release metadata, tag reference, or manifest request failed.
