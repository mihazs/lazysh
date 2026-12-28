---
"@lazysh/client": patch
---

fix(companion): install the companion from the Windows app again

Install companion failed from the Windows app on Linux and macOS hosts and in WSL distributions, because the app carried its install scripts with Windows line endings. Managed Herdr install was affected the same way.
