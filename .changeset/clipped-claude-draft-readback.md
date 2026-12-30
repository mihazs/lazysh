---
"@lazysh/client": minor
---

feat(agents): bring a long, partly hidden Claude draft into the Agent view

When the Agent view opens with an empty composer and Claude Code's own editor holds more rows than it shows, lazysh now reads the whole draft over tmux by moving only the caret, puts the caret back and fills the composer. Nothing is typed or sent. A draft it cannot prove stays in the terminal as before. Sending a clipped draft also works on slower links and with lines that exactly fill a row.
