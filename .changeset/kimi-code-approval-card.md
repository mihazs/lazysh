---
"@lazysh/client": minor
---

feat(agents): approve or reject a Kimi Code tool call from the Agent view on tmux

A Kimi Code approval (run a command, write or edit a file) is now a card with Approve once, Approve for this session (second
tap) and Reject. Reject with feedback, a panel that scrolls or cuts a line, and Kimi Code's other dialogs stay in the
terminal. Also fixes **Rewind to an earlier message** not being offered for Kimi Code 2.11.0 and later, whose process is
named `kimi-code`.
