---
"@lazysh/client": patch
---

fix(desktop): show the account usage of the distribution in a WSL terminal

A WSL terminal showed the accounts signed in on Windows. Its usage is now read by the lazysh companion inside the distribution, so it needs a companion there; without one the app asks you to install it.
