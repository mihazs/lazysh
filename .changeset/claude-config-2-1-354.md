---
"@lazysh/client": patch
---

fix(agents): use the Claude Settings card again on Claude Code 2.1.354

Claude Code 2.1.354 redrew `/config`, `/status`, `/usage` and `/stats`, which left the Agent view card without its Config switches and with the tabs and Close disabled. The card reads both the new and the older screens.
