---
"@lazysh/client": patch
---

fix(agents): send verified multiline Claude drafts from Agent view

Claude drafts visible in tmux can be sent from the native composer after the host checks line breaks and wrap spaces. If the editor changes before submission, the draft stays in Agent view.
