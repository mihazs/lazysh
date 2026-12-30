---
"@lazysh/agent": patch
---

fix(agents): show cancelled and /goal prompts in a Grok Build conversation as Grok Build does

A prompt cancelled before any reply no longer runs into the next one, and `/goal` shows as one line naming the objective instead of the instructions Grok Build sends the model.
