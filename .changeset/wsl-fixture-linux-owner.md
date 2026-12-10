---
"@lazysh/client": patch
---

fix(test): run the Linux-backed WSL fixture on the Linux test host

Keep all Linux fixture and platform-neutral target assertions; macOS runs its own native PTY acceptance, not a simulated Linux distribution. No runtime defaults change.
