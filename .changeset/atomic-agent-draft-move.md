---
"@lazysh/client": patch
---

fix(agents): keep both drafts when another window saved one first

When a fresh agent pane reports its conversation, an unsent message now moves only if the saved drafts have not changed. If another window saved text for that conversation in the meantime, both drafts are kept and your editor keeps showing your own.
