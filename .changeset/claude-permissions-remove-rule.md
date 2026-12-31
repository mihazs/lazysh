---
"@lazysh/client": minor
---

feat(agents): remove Claude Code permission rules from the Agent view

On tmux, the `/permissions` card lists the rules of its Allow, Ask and Deny tabs
with a Remove button each. It opens Claude Code's own delete page, which is now a
card on Claude Code 2.1.326 and 2.1.354; confirming it takes a second tap.
