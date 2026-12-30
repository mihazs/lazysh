---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): change a Codex model from the chip while a terminal is attached, without leaving /model in the draft

A Codex model or effort change was refused as if the agent were answering a prompt whenever the terminal reports its colours, and the Agent view could take the typed `/model` into the message draft. The host's companion needs this version for the first part.
