---
"@lazysh/agent": patch
"@lazysh/client": patch
---

feat(agents): list Codex sub-agents with nickname and role and open their own conversation from the Agent view

A Codex sub-agent row now shows its nickname and role, an interrupted sub-agent reads as Stopped, and **Open conversation** reads the sub-agent's own rollout, read-only, with a way back. The rollout is found beside the parent's in the same Codex home and only when it names the parent as the thread that spawned it.
