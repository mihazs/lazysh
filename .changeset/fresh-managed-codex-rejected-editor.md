---
"@lazysh/client": patch
---

fix(agents): recover a rejected first Codex prompt before managed Herdr reports it

When Codex refuses the first long prompt of a new managed Herdr pane before it has reported a conversation, Agent view now offers Discard current agent input, as it does for a reported conversation. Confirming clears the rejected editor after the host verifies it is the same one. The draft and attachments stay in the composer, and the pane's one first Send stays spent. An older managed Herdr keeps the draft held without the control.
