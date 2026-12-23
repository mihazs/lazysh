---
"@lazysh/client": patch
---

fix(android): make the Android app about 7.5 MB smaller to download and install

The release APK shipped the C++ runtime with its debug data. It is now stripped, like the app's own library.
