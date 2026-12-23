---
"@lazysh/client": patch
---

fix(agents): say what a new agent on tmux 3.4 takes as its first prompt

When a longer or multiline first prompt is refused on tmux 3.4, the Agent view now says that one short plain line can still be sent, and keeps your draft.
