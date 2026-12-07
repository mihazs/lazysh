---
"@lazysh/client": patch
---

perf(agents): show a terminal's last known conversation as soon as the Agent view opens again, before the pane is checked

Coming back to a tmux or Zellij terminal whose agent the Agent view followed before now paints the last known messages and starts reading the conversation while the host is still asked which agent the pane runs. The message field and the other controls that act on the pane appear only after that check, and the messages are marked as possibly out of date until the host answers. Nothing is stored on disk.
