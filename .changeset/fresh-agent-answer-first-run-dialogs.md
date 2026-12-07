---
"@lazysh/client": minor
---

feat(agents): answer a freshly started agent's first-run dialog from the Agent view

The options of a first-run dialog card (Claude Code's text style page and approvals, Codex's sign-in pages and folder trust) on a tmux pane are now buttons that answer the dialog. A tap moves the highlight and presses Enter only while the pane still runs Claude Code or Codex and still shows exactly that dialog; a pane that changed gets no key, and nothing but a pick or a cancel can be sent this way. Herdr and Zellij panes without a session id, and pages that take text, still wait in the terminal.
