---
"@lazysh/agent": minor
---

feat(agent): retain bounded lifecycle observations on the host

The companion now stores up to 2,000 attention and completion observations for seven days, even when push is disabled, and exposes cursor-based reading through `event-journal`. This is raw host metadata, not a deduplicated notification inbox; pruning occurs on journal reads or new observations.
