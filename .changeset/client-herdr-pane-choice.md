---
"@lazysh/client": minor
---

feat(herdr): choose a named pane for stock Herdr Chat input

Choose and confirm a named pane for Chat input on an unchanged stock Herdr. When guarded input is unavailable, Chat offers a pane list from the attached server's tree, a confirmation that names the pane's current occupant (terminal ID, agent, working directory, label) and says stock Herdr cannot promise the original process, then Send (text plus Enter) and Escape through the pinned `herdr_pane_input` command. A changed occupant, a retired server, a lost acknowledgement or an unsupported host retires the confirmation with a plain message and keeps the draft; Stage stays the default and nothing is focused, resized or attached. Strings in English, Brazilian Portuguese and Spanish. No defaults change.
