---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): stop naming sessions after harness markup and space the activity list

A session whose first event was a background task notice or a message from another session was named after its raw tags, such as `<task-notification> <task-id>…`. Those messages no longer name a session, a later real prompt does, and older names that are markup are hidden. The cards of one project in the Activity list also have a gap between them now.
