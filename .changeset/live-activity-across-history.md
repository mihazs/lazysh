---
"@lazysh/client": patch
---

fix(agents): keep live turn status current while reading older messages

Agent view updates the Working and Waiting indicator without moving the transcript or marking earlier tool calls as running.
