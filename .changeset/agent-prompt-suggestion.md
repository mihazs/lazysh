---
"@lazysh/client": minor
---

feat(agents): show Claude Code's suggested next prompt as the Agent view composer placeholder

When Claude Code draws a suggested next prompt (faint text in its empty input box), the Agent view composer shows it as its placeholder, with a Use suggestion chip, and Tab or Right Arrow takes it as the draft. A suggestion is never mirrored into the draft as typed text. It is read from the tmux terminal only; Herdr, Zellij and the native terminal engine show none.
