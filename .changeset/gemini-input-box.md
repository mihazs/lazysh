---
"@lazysh/client": patch
---

feat(agents): show text typed in the Gemini CLI input box in the Agent view

A message started in the Gemini CLI terminal (0.72.0) now appears in the Agent view composer. It is read only: lazysh does not write into Gemini's box, and Send stays held while that box holds text.
