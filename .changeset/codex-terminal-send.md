---
"@lazysh/client": patch
---

fix(agents): submit Codex prompts sent from Agent view on tmux and Zellij

Codex 0.180 kept the message in its input box instead of sending it. Send now pastes it before pressing Enter. Long drafts are also no longer copied into the OpenCode or Codex input box when the agent would collapse them into a paste placeholder, which left them impossible to send.
