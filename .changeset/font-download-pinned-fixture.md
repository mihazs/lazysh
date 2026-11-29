---
"@lazysh/client": patch
---

test(fonts): run the CJK font download success case in CI against the pinned asset

The client CI job now restores the pinned CJK font into a cache and the success case of the font download runs there instead of only on request. No user-visible behaviour changes.
