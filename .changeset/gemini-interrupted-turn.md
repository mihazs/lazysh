---
"@lazysh/agent": patch
---

fix(agents): settle a Gemini CLI session when you press Esc on a running turn

The session row no longer stays at "working" until the next prompt. It now shows "Turn interrupted".
