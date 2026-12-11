---
"@lazysh/client": patch
---

fix(test): use the supported Windows account command in the older companion probe

The owned Windows OpenSSH acceptance fixture uses System32 whoami without
format switches so it can verify the same account under both Windows shells.
