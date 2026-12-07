---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): change the model and effort from the Agent view's model badge, starting with Claude Code

Tapping the badge opens the agent's own list of models, each with the efforts that model supports. One tap applies one change, for that session only: the saved default in `~/.claude/settings.json` is not touched. Changes asked while a turn runs wait for it to end. An agent or pane that cannot switch shows the badge read-only with the reason, in English, Portuguese and Spanish, instead of the old "unavailable" text. Claude Code on tmux works now; the companion gains `lazysh-agent models --pane-id` and `set-model`, and a host with an older companion keeps the `/model` shortcut.
