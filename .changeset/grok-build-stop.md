---
"@lazysh/client": minor
---

feat(agents): stop a running Grok Build turn from the Agent view on tmux

The Agent view now shows **Request stop** while Grok Build runs a turn in tmux. It sends Ctrl+C, only while the terminal shows the
running turn and an empty prompt box; otherwise nothing is sent and the view says so. No default changed.
