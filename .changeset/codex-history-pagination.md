---
"@lazysh/agent": patch
---

fix(agents): keep paging long Codex histories in Agent view

Open the newest page and scroll to older turns even when a Codex rollout contains more than 100,000 records. The companion still returns bounded pages and verifies the active conversation.
