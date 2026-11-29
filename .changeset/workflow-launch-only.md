---
"@lazysh/client": patch
---

feat(agents): say when a running workflow has no details yet instead of showing an empty row

A workflow whose launch is known but whose run files are not yet readable shows "Started; details are not available yet" in the background-work panel, and a workflow launched from a script file is titled by that file's name. Several workflows still each get their own row. No default changes.
