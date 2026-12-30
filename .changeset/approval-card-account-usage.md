---
"@lazysh/client": minor
"@lazysh/agent": minor
"@lazysh/account-usage": minor
---

feat(approvals): show the usage of the account that raised a request on its card

An approval card from Claude Code or Codex now shows the quota of the account that agent is signed in to, with a label when
it is stale. When the host cannot tell which account that is (another provider, an API key, Copilot CLI, an older
companion), the card says the usage is unavailable. Update the companion on the host to get it.
