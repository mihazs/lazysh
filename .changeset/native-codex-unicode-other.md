---
"@lazysh/client": patch
---

fix(agents): accept Unicode in Codex Other answers

The native follow-up field accepts single-line answers such as café and 日本 on guarded tmux and managed Herdr. The host checks the exact visible answer and caret before sending Enter.
