---
"@lazysh/client": patch
---

fix(agents): keep Codex follow-up questions answerable in Agent view

A question opened while Codex is still working now remains visible in the Agent view. The question's controls wait for the guarded input connection instead of directing the user to Terminal; reconnect does not send the composer draft or repeat an answer.
