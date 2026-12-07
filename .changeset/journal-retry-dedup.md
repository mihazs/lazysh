---
"@lazysh/agent": patch
---

feat(agent): record a repeated lifecycle report once in the event journal

A report that repeats the stored state of a session with no other report between, such as a provider retry of the same question, no longer adds a second journal entry; a question asked again after the agent resumed does. The journal now uses the same transition rule as push notifications.
