---
"@lazysh/client": patch
---

fix(agents): submit messages sent to Gemini CLI from the Agent view over tmux

The message no longer stays in Gemini CLI's input box. A prompt taken from that box, such as one a rewind returns, can now be edited and sent: **Send** empties the box first.
