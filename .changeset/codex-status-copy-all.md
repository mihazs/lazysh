---
"@lazysh/client": minor
---

feat(agents): copy Codex Session status from the Agent view on tmux

The Session status card has a new **Copy all** button. The copy asks for your permission in Agent view before it reaches this device's clipboard, as any clipboard request from a terminal program now does. The card is also recognized for Codex signed in with an API key. Herdr, Zellij and rmux do not offer Copy all yet.
