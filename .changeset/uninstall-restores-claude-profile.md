---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(companion): removing lazysh from a host leaves your Claude settings as they were

Removing the lifecycle hooks no longer leaves an empty `hooks` object in a Claude Code `settings.json` that had none before. Hooks installed by an earlier version keep the previous behavior.
