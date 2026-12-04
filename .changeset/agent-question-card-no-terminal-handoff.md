---
"@lazysh/client": patch
---

fix(agents): a question shown as a card in the Agent view no longer also asks you to open the terminal

The dock under the conversation drew "The agent is waiting for you in the terminal", the raw screen and Show terminal next to the question card of a Claude Code question. It now leaves a question the conversation shows as a card to that card; a question with no card (records not read yet, or an agent that records none) still shows the screen and the terminal handoff.
