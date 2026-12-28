---
"@lazysh/client": patch
---

fix(android): delete the photos taken for attachments from app storage

A picture taken with Photo or camera stayed in the app's storage until you uninstalled lazysh. The app now removes these captures the next time it opens, including pictures taken before this update. Nothing else is deleted.
