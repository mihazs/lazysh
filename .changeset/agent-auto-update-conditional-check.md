---
"@lazysh/agent": minor
---

feat(agent): reduce repeated companion update metadata downloads

Scheduled checks reuse a validated ETag for the same release channel. A changed listing is verified again, and installation still resolves and verifies the release independently.
