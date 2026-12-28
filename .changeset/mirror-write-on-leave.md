---
"@lazysh/client": patch
---

fix(agents): keep what you typed when switching from the Agent view to the terminal

Text typed in the Agent view just before the switch now reaches the agent's input box at once, and a write already replacing the box is finished instead of stopping with the box empty.
