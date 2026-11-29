---
"@lazysh/client": minor
---

feat(agents): show the session name in the Agent view header and its agent switcher

Under Herdr the header and every row of the agent switcher now carry the session's name (your rename first, then the title the companion reports) above the state and folder, so a dozen sessions of one vendor and folder can be told apart. A session with no name, or on an older companion that reports no titles, keeps today's text. The tmux and Zellij session list shows the name too.
