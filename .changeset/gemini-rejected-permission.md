---
"@lazysh/agent": patch
---

fix(agents): settle a Gemini CLI session when you reject its permission dialog

The session row no longer stays at "needs your approval" until the next prompt. It now shows "Turn interrupted".
