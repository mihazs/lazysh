---
"@lazysh/client": minor
---

feat(agents): show a freshly started agent's first-run dialog in the Agent view instead of an empty view

The Agent view of a tmux pane whose Claude Code or Codex has not reported yet, and so has no conversation, now shows the dialog the agent is asking (Claude Code's text style page and approvals, Codex's sign-in pages and folder trust) as a card with large options, instead of "No agent conversation for this terminal". The card is read-only for now: answer in the terminal. Pages that take text, such as a login link or an API key, say the agent is waiting in the terminal. The card scrolls inside the view, so no option sits under the keyboard.
