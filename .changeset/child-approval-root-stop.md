---
"@lazysh/agent": patch
---

fix(agents): keep a session waiting while a sub-agent's permission dialog is open

For Claude Code and Codex, the parent finishing its turn no longer marks the session done or working in the background while a sub-agent still asks for permission.
