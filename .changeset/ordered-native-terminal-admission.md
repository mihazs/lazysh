---
"@lazysh/client": patch
---

fix(terminal): preserve keyboard input order during native queue admission

Terminal text and key sequences reach the native input queue in renderer order for each session. An earlier refused write stops its queued suffix rather than submitting it out of order.
