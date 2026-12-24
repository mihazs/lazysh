# Recorded Grok Build session

Unlike `../grok-acp`, these two files were written by a real Grok Build, 1.0.116 (`d45bc0d81417`, npm `@xai-official/grok`), on 2026-12-24 UTC.
No account and no xAI model took part: Grok Build ran in a tmux 3.8a pane inside a container with no network, with a scratch `HOME`, a
throwaway API key and a local chat-completions stand-in that returned scripted tool calls and text. So the prompts, replies and tool calls
are fixtures; the hook input, the record shapes and their order are Grok Build's own.

- `hooks.jsonl`: one line per hook run, `{"tmuxPane": $TMUX_PANE, "input": <the JSON Grok Build wrote to stdin>}`. It was recorded by an extra
  hook on every event, `PreToolUse` and the sub-agent events included, which the printed companion fragment does not install.
- `updates.jsonl`: the session file of the same run, unedited. `global/lazysh` is the printed companion fragment, `global/record` the recorder,
  `global/notes` a `PostToolUse` hook that returned a `systemMessage`.

The run, in order: a turn with a plan and a shell command; a question (`ask_user_question`), answered; an approved command; a request that failed
once with HTTP 503 and was retried; `/recap`; a turn cancelled with Ctrl+C; a sub-agent whose command needed approval; a prompt taken back with
`/rewind`; a request refused with HTTP 400.
