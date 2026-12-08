---
"@lazysh/client": minor
---

feat(agents): read Claude Code's suggested next prompt on the native engine, Herdr and Zellij

The Agent view composer now shows the suggested next prompt as its placeholder, and the input box mirror no longer takes it for typed text, on the native terminal engine, Herdr and Zellij as it already did on tmux with the xterm.js engine. The native core tells which cells are drawn faint, and the host reads of a Herdr pane (`herdr agent read --format ansi`) and of a Zellij pane (`zellij action dump-screen --ansi`) keep which text is faint. A Zellij that does not accept `--ansi` is read as before, without a suggestion.
