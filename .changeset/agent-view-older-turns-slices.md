---
"@lazysh/client": patch
---

perf(agents): keep the app responsive while older turns load in the Agent view

A conversation still shows its newest turn first. The older turns now mount in small slices instead of one long task, and the view stays at the latest message if the host answers meanwhile.
