---
"@lazysh/client": minor
---

feat(agents): rewind a Kimi Code conversation from the Agent view

In a tmux pane, Rewind to an earlier message and Edit and resend from here open Kimi Code's own `/undo` picker as a card. Choosing a prompt asks for a second tap, removes it and every later turn, and leaves it in Kimi Code's input box in the terminal to edit and send. No files are restored.
