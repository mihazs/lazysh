---
"@lazysh/client": minor
---

feat(wsl): install the companion inside a WSL distribution from the app

A WSL session without lazysh-agent shows **Install in WSL**: the distribution downloads the pinned release, checks its size and SHA-256, self-tests it and places it in its own user data folder, then the Agents board, approvals and hooks work there. Real Windows WSL runtime verification remains pending.
