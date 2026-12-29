---
"@lazysh/client": patch
---

fix(ios): keep the app responding while the native terminal starts

On iOS and macOS the native terminal created its GPU renderer on the app's main thread. While that ran the app answered nothing, so a switch back to xterm.js could not finish. The renderer now starts off the main thread.
