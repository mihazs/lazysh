---
"@lazysh/client": patch
---

fix(agents): verify the selected Codex rewind prompt on tmux before confirming

The native host requires the exact chosen prompt's reverse ink in the live transcript before pressing Enter. An ambiguous or unverified selection remains held in Agent view.
