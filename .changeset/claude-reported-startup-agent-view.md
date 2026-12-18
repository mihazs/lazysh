---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): open fresh Claude Code conversations in Agent view before the first prompt

A verified Claude Code startup report in a Linux tmux pane opens an empty conversation with an editable draft. Send checks the live pane and Claude editor, and the first reply appears in the same Agent view.
