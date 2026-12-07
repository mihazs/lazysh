---
"@lazysh/client": patch
---

feat(agents): show the model badge on Grok Build sessions with the reason it cannot be changed

A Grok Build session records no model, so its badge was missing from the Agent view. It now reads "Unknown model" and says "Grok Build can't change model from here." when tapped. Switching stays off until it has been observed on a real Grok Build.
