---
"@lazysh/client": patch
---

perf(agents): show a Herdr terminal's last known conversation before its pane is read

Coming back to a Herdr terminal whose focused pane the Agent view linked to a conversation before now paints the last known messages and starts reading the conversation while Herdr is still asked for its server list and tree. The message field and the other controls that act on the pane appear only after that reading, and the messages are marked as possibly out of date until the host answers. A pane that no longer holds that agent hides the conversation again. Nothing is stored on disk.
