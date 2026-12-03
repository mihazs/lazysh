---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): start separate Antigravity conversations from Agent view

A selected Antigravity project can start a separate ACP conversation with streamed updates and cancellation. Review bounded permission requests and choose an explicit once-only response, or cancel the turn; structured questions may fall back to chat, and existing selected records remain read-only. An idle app-created conversation can reconnect while its host channel remains open; the reconnect action keeps the messages already on screen. Use Reload conversation history to replace them with bounded text history when the provider supports loading that session.

Restore the previous conversation after returning to Agent view on the same connected host and project.
