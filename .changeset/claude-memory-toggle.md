---
"@lazysh/client": minor
---

feat(agents): show Claude Code's focused Auto-memory toggle in Agent View

When the /memory footer explicitly selects the toggle, show its current value and offer a guarded Space action to change it. Unrecognized layouts remain non-actionable; native focus navigation is tracked in #4533. No defaults change.
