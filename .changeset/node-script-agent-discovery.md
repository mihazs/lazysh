---
"@lazysh/agent": patch
---

fix(agents): recognize agents that run as node or bun scripts on macOS, Windows and behind package shims

The host companion now sees these agents on macOS and Windows, where it reads the command line of `node` and `bun` processes only and never returns it. Linux also recognizes the current Gemini CLI, Qwen Code, Oh My Pi and OpenClaw entry scripts run by path, so their reported sessions can carry the Live process label. Update the host companion to get it.
