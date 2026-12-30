---
"@lazysh/client": minor
---

feat(desktop): start New agent without a multiplexer in a WSL terminal

The agent opens in a new terminal of the same distribution instead of being refused. It is looked up on the login
`PATH` of the distribution, so an agent in `~/.local/bin` is found.
