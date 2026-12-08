---
"@lazysh/client": minor
---

feat(agents): tick a check list and fill in a text box from the Agent view, with API keys and codes kept in the terminal

Claude Code's project MCP approval now shows one checkbox per server and an **Enable selected** button in the Agent view: a tap ticks the row with the arrows and Space, each key is checked against the terminal screen first and read back after, and Enable selected moves to its row and presses Enter only once the screen shows it there. A plain text box such as `/add-dir` shows a field that types the line only when you tap **Send**. A box that asks for an API key, a token or a login code shows no field and says to type it in the terminal. English, Portuguese and Spanish.
