---
"@lazysh/client": patch
---

feat(agents): type a Claude Code API key or login code in a masked field in Agent view

On a tmux host, a Claude Code page that asks for a key or a code now has a masked field and Send in the card. The value is sent once, only while the pane still shows that field, and is never kept in the draft, the conversation or storage. Codex, Herdr, Zellij and rmux keep the read-only note.
