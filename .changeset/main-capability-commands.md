---
"@lazysh/client": patch
---

fix(native): restore missing permissions for native terminal, agent and notification actions

Allow the five already registered commands from the local main window so native selection reflow, Codex child threads, desktop push enrollment and foreground proof can invoke their existing guarded handlers. Remote pages remain denied.
