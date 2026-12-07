---
"@lazysh/client": patch
---

fix(agents): the question card follows the page the terminal shows and stops when a key does not move it

A question with several pages now reads the page from the agent's screen (Claude Code and Codex): a page moved in the terminal moves the card, nothing is sent to a page the terminal has left, a terminal on Claude Code's review page shows **Submit answers**, and a key that leaves the terminal on the same page stops the flow with a message instead of sending more.
