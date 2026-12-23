---
"@lazysh/client": patch
---

fix(companion): answer at once while a Windows host updates its companion

The command that started an automatic companion update on a Windows host waited until the update finished, holding the SSH channel open. The reply now returns right away and the update carries on in the background.
