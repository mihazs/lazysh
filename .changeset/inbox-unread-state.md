---
"@lazysh/client": minor
---

feat(agents): mark opened inbox notifications read and list only unread ones by default

The notification inbox now hides events you have opened. **Show read** lists them again, marked Read, and a newer event from the same agent session is unread again. Read state is stored with the row on this device. Rows stored by an earlier version show as unread. Opening a row from a system notification also marks it read.
