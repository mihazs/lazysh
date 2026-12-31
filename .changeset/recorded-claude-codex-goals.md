---
"@lazysh/agent": patch
---

fix(agents): show cleared and achieved Claude Code and Codex goals, and no blank view while one runs

A goal the Codex agent completed now shows as achieved, and one cleared in Codex or Claude Code leaves the Agent view instead of staying paused or showing as achieved. A Claude Code conversation no longer goes blank while it waits for the reply to `/goal` or to a Stop hook.
