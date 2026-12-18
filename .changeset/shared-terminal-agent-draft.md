---
"@lazysh/client": patch
---

feat(terminal): share the Terminal composer draft with the Agent composer of the same tmux pane

In a tmux pane that runs one reported agent, the Terminal composer and the Agent composer now show one unsent draft with its attachments: an edit in either view is there when you switch to the other, and a send from the Terminal composer clears it once. A failed send keeps the draft. The draft follows the verified pane, so another pane or conversation never receives it, and nothing is sent from the Terminal composer while the pane is being read again. Panes without a linked agent, Herdr and Zellij keep their own Terminal draft for now.
