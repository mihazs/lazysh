---
"@lazysh/client": patch
---

fix(agents): submit a verified mirrored Claude draft once from Agent view

A visible single-line Claude Code draft on tmux is checked at logical End before sending Enter. Unverified mirrored drafts stay in the native composer, without retyping them or asking you to switch views.
