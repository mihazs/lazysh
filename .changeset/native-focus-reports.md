---
"@lazysh/client": patch
---
fix(terminal): tell programs about focus changes on the Native engine

A program that enables focus events (as vim and tmux can) now learns when the terminal gains or loses focus on the Native engine, as it already does with xterm.js.
