---
"@lazysh/client": minor
---

feat(agents): put the Agent view composer caret where the terminal caret is in the OpenCode input box

When the text of the OpenCode box is taken into the composer on tmux, on its start screen and in a session, the composer caret lands where the terminal's cursor was in the box (the middle of a line, or of a multi-line or wrapped box) instead of at the end. Herdr and Zellij, whose screen has no cursor, keep the caret at the end.
