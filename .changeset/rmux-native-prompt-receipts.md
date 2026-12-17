---
"@lazysh/client": minor
---

feat(rmux): send ordinary messages from Agent view on verified 0.11 displays

Claude Code and Codex on a bound rmux 0.11 remote display can receive ordinary native messages using a confirmed pane receipt. Multiline and long (up to 64 KiB) messages require bracketed paste. Older or unbound rmux displays and advanced Agent actions remain limited; a waiting request holds Send without redirecting to Terminal.
