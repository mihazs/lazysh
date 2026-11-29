---
"@lazysh/client": minor
---

feat(agents): name a Claude Code or Codex session in the Agent view by the title the vendor already gave it

When a Claude Code session has a rename (`custom-title`) or a generated title (`ai-title`), or a Codex session has a thread name, the Agent view shows that instead of the first prompt. The companion reads it only from a hook installed with `--reported-history` and only while transcript discovery is on; with discovery off the first-prompt name stays. The name is cut to one line of at most 80 characters like every name. No default changes.
