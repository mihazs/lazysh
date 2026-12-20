---
"@lazysh/client": patch
---

feat(agents): send a short first prompt natively to a fresh agent pane on tmux 3.4

tmux 3.4 cannot report bracketed paste, so a fresh Claude Code or Codex pane used to keep the first prompt as a draft. A printable single line of at most 128 bytes is now typed into the exact empty editor, read back with the caret at its end and submitted once. Longer, multiline or unverified drafts stay native; no key is sent for them.
