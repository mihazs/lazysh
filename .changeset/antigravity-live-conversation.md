---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): start separate Antigravity conversations from Agent view

A selected Antigravity project can start a separate ACP conversation with streamed updates and cancellation. Review bounded permission requests and choose an explicit once-only response, or cancel the turn; structured questions may fall back to chat, and existing selected records remain read-only. An idle app-created conversation can reconnect while its host channel remains open; earlier messages stay on screen and are not replayed.
