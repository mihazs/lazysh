---
"@lazysh/client": minor
---

feat(terminal): add a guarded draft insert for Zellij panes that never presses Enter

The client can now paste a draft into the input box of a Claude Code or Codex agent in a Zellij pane without submitting it. The pane is re-read and checked in the same host call that pastes the text, so a pane that closed, exited or no longer runs the agent receives nothing. Stock Herdr still refuses an insert, and the Agent view composer does not use this yet.
