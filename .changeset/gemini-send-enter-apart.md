---
"@lazysh/client": patch
---

fix(agents): edit and send a prompt taken from Gemini CLI's input box over tmux

A prompt the composer took from that box, such as one a rewind returns, can now be edited and sent: **Send** empties the box first. A box showing ten rows of a longer draft is no longer read as the whole draft.
