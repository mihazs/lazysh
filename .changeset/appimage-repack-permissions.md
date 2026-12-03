---
"@lazysh/client": patch
---

fix(release): restore AppImage permissions before repacking

Reuse the original AppImage runtime during repacking and report a bounded failure classification if the packer fails.
