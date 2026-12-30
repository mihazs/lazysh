---
"@lazysh/client": minor
---

feat(agents): rewind and edit an earlier OpenCode prompt from the Agent view

On tmux, **Rewind to an earlier message** and **Edit and resend from here** open OpenCode's own `/timeline` and Message Actions as native cards. The app never chooses Revert: it takes one more tap that says OpenCode also restores the files changed since that message. The reverted prompt appears in the composer.
