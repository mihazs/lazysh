---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): change the model and effort of a Claude Code session in Zellij and Herdr, not only tmux

The model badge in the Agent view now switches a Claude Code session running in a Zellij or Herdr pane the same way as in tmux: the companion opens the agent's own `/model` dialog, picks the model and effort, uses it for this session only (never the saved default), and reports the change only after reading it back from the pane. It types into a pane only when the prompt box is empty and no turn is running, and a Zellij pane that is gone is refused. rmux and a terminal with no multiplexer still show the model read-only, now with a hint to use a tmux, Zellij or Herdr pane. `lazysh-agent models` and `set-model` take `--pane-id zellij:<session>:<n>` or `herdr:<session>:<pane id>`; update the companion on the host to use it.
