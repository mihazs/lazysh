---
"@lazysh/agent": patch
---

fix(agents): show Codex sub-agent spawns, messages, waits and results as cards in the Agent view conversation

A Codex conversation now has a card for each sub-agent it spawns, messages, waits for, finishes or interrupts (`spawn_agent`, `send_message`, `wait_agent`, `agent_completed`, `interrupt_agent`), naming the sub-agent, its model and effort. Codex encrypts the task and message texts on disk, so the cards never show what was said.
