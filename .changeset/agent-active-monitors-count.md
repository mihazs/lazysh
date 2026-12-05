---
"@lazysh/client": patch
---

fix(agents): count only active monitors in the Agent view and list them first

The background-work panel counts the monitors that still run instead of every monitor the conversation started, lists them before the ended ones and folds the history behind "N more". A monitor that reached its deadline now ends as done, and one that reported an event no longer ends with it.
