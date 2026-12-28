---
"@lazysh/client": patch
---

fix(agents): keep the typed answer in view and name a Chat about this reply

In the Agent view, opening the keyboard could scroll the typed answer field of a question out of sight. A question you
set aside with Chat about this showed the note Claude Code writes for its agent; it now says what you chose.
