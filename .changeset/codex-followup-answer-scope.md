---
"@lazysh/client": patch
---

fix(agents): start each Codex text follow-up with its own answer field

Agent view clears the previous answer when Codex advances to another text question and keeps the draft when the same question's footer reflows.
