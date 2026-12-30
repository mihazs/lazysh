---
"@lazysh/client": patch
---

fix(agents): say when a new managed Herdr agent already took its first prompt, and keep it after a reload

A second first prompt for a new Claude Code or Codex in a managed Herdr pane is now refused before anything is staged, with a message that says why and keeps the draft. The unconfirmed prompt also follows the conversation when the agent reported while the app was closed. Both need the updated managed Herdr; an older one behaves as before.
