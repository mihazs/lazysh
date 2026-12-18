---
"@lazysh/client": patch
---

fix(agents): release a staged prompt's saved marker when the transfer stops before it is sent

Hiding the Agent view or rechecking the conversation during a large prompt transfer no longer leaves Send blocked. Only a prompt that was never submitted is released, and a submitted prompt stays held until the conversation confirms it.
