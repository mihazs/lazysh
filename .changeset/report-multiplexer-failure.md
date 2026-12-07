---
"@lazysh/agent": minor
---

feat(notifications): Accept a verified multiplexer failure from a connected client for relay delivery

The companion gains `lazysh-agent relay report-multiplexer-failure --event-id <uuid>`. With relay delivery enabled it queues one `multiplexer_failed` alert under the client's UUID, so a repeated report is sent once. It does nothing while delivery is off. The app does not call it yet.
