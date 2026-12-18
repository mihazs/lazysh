---
"@lazysh/client": patch
---

feat(agents): discard oversized rejected Codex input without opening Terminal

A separately confirmed action clears the current agent editor, not the retained native draft. Send is restored only after the guarded tmux host verifies an empty Codex editor.
