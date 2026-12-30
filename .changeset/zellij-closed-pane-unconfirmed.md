---
"@lazysh/client": patch
---

fix(zellij): a message to a pane closed just before it arrived now reads as unconfirmed and keeps the draft

Zellij accepts a write to a closed pane without an error, so the Agent view reported it as sent and cleared the draft. Send, Stop, dialog answers and draft insert now check that the pane is still there after writing. A message that closes its own pane, such as /exit, can also read as unconfirmed.
