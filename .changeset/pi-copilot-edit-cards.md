---
"@lazysh/client": patch
---

fix(agents): show the diff card for Pi edits and GitHub Copilot CLI new files

A Pi `edit` call and a GitHub Copilot CLI `create` call showed as plain tool cards, without the changed lines. Both now
show the file card with its added and removed lines.
