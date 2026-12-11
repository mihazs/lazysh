---
"@lazysh/client": patch
---

fix(agents): keep recorded Codex sub-agent conversations and parent drafts separate

A Codex sub-agent opens its positively linked recorded conversation in Agent view instead of switching the terminal. While reading a child or workflow the parent composer and action authority are held, preserving the draft and native Back navigation. Unlinked threads show their unavailable state without a Terminal action. Live child input remains a separate guarded capability.
