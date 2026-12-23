---
"@lazysh/client": patch
---

fix(agents): drop turns undone in Kimi Code from the Agent view

After `/undo` or the undo picker in Kimi Code, the read-only records view now shows the conversation as the agent holds it. Update the companion on the host to get it.
