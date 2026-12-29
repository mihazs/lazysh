---
"@lazysh/client": patch
---

fix(agents): discard a rejected Codex prompt whether its editor is ruled or shaded

With current Codex, **Discard current agent input** could fail after a length refusal: on tmux when the
editor is shaded, and on managed Herdr when it is ruled. Both now accept both layouts, and the refusal
status says longer text can go to the agent as an attached file.
