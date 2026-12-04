---
"@lazysh/client": minor
---

feat(agents): put Send outside the message field in the Agent view composer, like WhatsApp

Send, and Stop while the agent works, are now round 44 px buttons beside the message field instead of inside it. The field grows upward and scrolls inside itself while Send stays at its bottom corner, so nothing moves when the keyboard opens or the draft wraps. Names, roles and tab order are unchanged.
