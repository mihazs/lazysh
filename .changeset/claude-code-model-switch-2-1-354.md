---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): switch the Claude Code 2.1.354 model and effort from the Agent view again

Every change from the composer chip was refused and left `/model` open in the pane. The `Switch model?` question of a
cached conversation is now answered, a phone-wide pane is read, and the Effort choice stays after a model change. Needs the updated companion on the host.
