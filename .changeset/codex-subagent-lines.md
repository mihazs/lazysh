---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): show what a Codex agent and its sub-agents say to each other as lines in the Agent view

A Codex conversation now shows each sub-agent interaction as one line that stays in its turn, outside the folded activity: the sub-agent started, a message or follow-up sent to it, its readable final answer (open the line to read it), its other messages, a wait with its result, the status listing and a sub-agent finished or stopped. The lines name the sub-agent by the nickname and role in its own rollout when the companion finds it, and never show Codex's encrypted texts. They replace the `spawn_agent`, `send_message`, `wait_agent`, `agent_completed` and `interrupt_agent` tool cards, which sat inside the folded activity row; there is no setting to bring the cards back.
