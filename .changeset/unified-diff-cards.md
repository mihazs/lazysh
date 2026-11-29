---
"@lazysh/client": minor
---

feat(agents): show a unified diff from a patch tool as one card per file in the Agent view

A patch tool call whose input is a unified diff (`--- a/x`, `+++ b/x`, `@@` hunks, in `patch`, `patchText`, `diff` or `unified_diff`) now draws a diff card per file, labelled created, edited, deleted or renamed, with added and removed line counts. Before, only the Claude Code edit tools and `*** Begin Patch` patches did. No default changes.
