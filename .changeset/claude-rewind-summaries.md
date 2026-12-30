---
"@lazysh/client": minor
---

feat(agents): summarize a Claude Code conversation from the Agent view's rewind

On tmux, **Summarize from here** and **Summarize up to here** can now be confirmed in the Agent view, with an optional context of up to 80 characters that is read back before it is submitted, and a running or failed summary can be cancelled. On a short pane, **Show the full warning** scrolls Claude's restore page so a code restore can be confirmed. A managed Herdr pane still offers only the restores.
