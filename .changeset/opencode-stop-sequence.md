---
"@lazysh/client": patch
---

fix(agents): keep both OpenCode Stop keys on the same conversation

Agent view keeps Stop busy until both Escapes have been sent to the confirmed
OpenCode pane. If the conversation changes in between, the second Escape is
discarded.
