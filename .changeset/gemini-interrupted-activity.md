---
"@lazysh/agent": patch
---

fix(agents): show an interrupted Gemini CLI turn as stopped in the Agent view

After you pressed Esc on a running turn, the Agent view could keep showing the session as working.
