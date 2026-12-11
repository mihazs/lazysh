---
"@lazysh/client": patch
---

fix(agents): keep a fresh composer open when another tmux server reuses its pane number

Recheck the conversation within the attached tmux server so an unrelated pane with the same numeric ID does not repeatedly interrupt the draft or focus.
