---
"@lazysh/client": patch
---

fix(agents): stream large native tmux prompts without a fixed message cap

Claude Code and Codex on tmux can submit a large draft from a freshly verified empty editor without repeating it or imposing the former 64 KiB message cap. Transfer is cancellable until the final paste; the full draft is retained until the conversation confirms its exact digest. Actual Codex length refusals appear natively. Other backends and the agents themselves may still impose limits.
