---
"@lazysh/client": minor
---

feat(agents): resume an earlier Agent view session in a new pane under tmux, Zellij and Herdr

**Resume in a new pane** reviews, then starts the agent's own resume command (`claude --resume <id>` or `codex resume <id>`) in a new window, pane or workspace of the session's folder, and the Agent view follows it. Without a launcher, **Resume in the terminal** still stages the command. Nothing runs before the reviewed commands are confirmed.
