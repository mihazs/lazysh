---
"@lazysh/client": patch
---

fix(agents): submit Gemini CLI messages sent from the Agent view on tmux

On tmux, Send left the message unsubmitted in Gemini CLI's input box; Enter is now pressed on its own.
