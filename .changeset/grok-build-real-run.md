---
"@lazysh/client": patch
---

fix(agents): hold the draft while Grok Build asks a question, and keep its conversation readable

A Grok Build question looked like a running turn, so a message sent from the Agent view went into the question card, where a digit answers it. It now shows as waiting for your answer and the draft is held. A conversation also no longer fails to open after a retried or failed model request, a hook message or a recap. Update the companion on the host to get this.
