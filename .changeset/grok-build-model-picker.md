---
"@lazysh/client": minor
---

feat(agents): switch Grok Build's model and reasoning effort from the Agent view

The model badge of a Grok Build session now shows what the session uses and opens the picker, under tmux, Zellij and
Herdr. Grok Build has no session-only switch, so the choice also becomes its default for new sessions; the picker says so.
Update the companion on the host to use it.
