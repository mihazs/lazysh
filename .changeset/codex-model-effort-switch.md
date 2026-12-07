---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): change a Codex session's model and reasoning effort from the Agent view's model badge

The badge of a Codex session on tmux now opens the list from Codex's own model cache, each model with the levels it supports (Low to Extra high, and Max and Ultra where the model has them). A choice applies to that session only: `~/.codex/config.toml` is not touched. It needs an idle prompt, so a change asked while a turn runs waits for the turn to end. Codex 0.174 is the line this was observed on; another version, or a terminal without tmux, shows the badge read-only with the reason. The companion's `models` and `set-model` now answer for Codex, so update the companion on the host.
