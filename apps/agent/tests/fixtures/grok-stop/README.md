# Recorded Grok Build 1.0.122 screens around a cancelled turn

Written by a real Grok Build 1.0.122 (npm `@xai-official/grok`) on 2026-12-30 UTC with `tmux capture-pane -p`, in a scratch `HOME`,
a network namespace with loopback only, a throwaway API key and a local chat-completions stand-in that streams slowly.

- `running.txt`, `running-narrow.txt` (44 columns): a turn runs and the prompt box is empty.
- `running-draft.txt`: a turn runs with text in the box.
- `cancelled.txt`: after that turn was cancelled; no turn runs.

Each file keeps the rows around the prompt box, without the blank rows.

The same run showed:

- Escape, once or twice, does not cancel a running turn (Grok answers "Press Ctrl+c to cancel the turn").
- One Ctrl+C on an empty box cancels the turn, during a reply and during a shell command; the `stop_cancelled` hook runs and
  `updates.jsonl` records `stop_reason: cancelled`, `cancelTrigger: ctrl_c`.
- With text in the box, the first Ctrl+C only clears the text and the turn goes on.
- With a queued follow-up, Ctrl+C cancels the running turn and the follow-up is sent.
- On an idle screen, a second Ctrl+C within about a second quits Grok Build.
