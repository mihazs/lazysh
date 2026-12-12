---
"@lazysh/client": patch
---

fix(agents): keep typing in Agent view while a tmux conversation is rechecked

The editor keeps its draft, focus and caret during a temporary report failure. Sending resumes once the same conversation is verified again.
