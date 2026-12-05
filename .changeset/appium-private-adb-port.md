---
"@lazysh/client": patch
---

fix(test): keep Appium on the configured ADB server

Custom ADB_SERVER_SOCKET endpoints are rejected; use ANDROID_ADB_SERVER_PORT for a private server.
