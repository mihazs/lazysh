---
"@lazysh/client": patch
---

fix(tmux): let a program's clipboard copy inside tmux reach the terminal again

A program that copies with `tmux load-buffer -w`, as Codex does, could be handed to lazysh's own background tmux connection and lost, so no clipboard request appeared. The copy now reaches the terminal, which asks before writing to the clipboard as before.
