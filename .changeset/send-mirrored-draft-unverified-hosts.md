---
"@lazysh/client": patch
---

fix(agents): send a mirrored draft from Agent view to Codex, OpenCode, Zellij and stock Herdr

Send kept the draft forever once it had been copied into the agent's input box. It now empties that box, checks it is empty, and sends the draft once. A box edited in the terminal is left alone.
