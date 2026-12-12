---
"@lazysh/client": patch
---

fix(agents): keep Codex follow-up drafts when a host screen read fails

Agent view keeps an open text question visible and preserves the answer draft until a fresh host screen arrives. Input stays disabled while the screen is unavailable.
