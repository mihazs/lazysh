---
"@lazysh/client": minor
"@lazysh/agent": patch
---

feat(agents): show an empty chat for an Agent view session with no messages yet

A freshly started agent now opens as a chat with its composer instead of a list of sessions or a read error, in tmux, Zellij and Herdr. The list of sessions moves to the options for a pane that runs a known agent. Update the host companion: older ones show a read error until the agent writes its first message.
