---
"@lazysh/client": patch
---

fix(agents): keep the agent's input box in step after a pause at a space or new line

A draft paused on a trailing space or line break is no longer refused as other text in the box, and Send is not held for it.
