---
"@lazysh/client": minor
---

feat(agents): complete skills and custom commands in the Agent view slash menu

Typing `/` in the Agent view composer for Claude Code now also lists the session's skills and the custom commands and skills in the project and home `.claude` folders, matching by prefix first and then by any part of the name. Choosing one only inserts its text.
