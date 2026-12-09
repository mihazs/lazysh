---
"@lazysh/client": patch
---

fix(agents): read Codex's input box when the terminal has no color and Codex draws it without rules

The Agent view composer mirrored nothing from Codex's input box, and wrote nothing into it, when Codex was started with `NO_COLOR` or in a terminal without 256 colors: Codex then draws no rules around the box. The box is now read from its `›` rows above the model row, including a wrapped or multi-line draft and the caret; a dialog, or a screen without the box, is still left alone. A box of several rows needs the pane width, so Herdr and Zellij read only a one-row box there.
