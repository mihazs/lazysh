# Recorded Grok Build 1.0.116 model screens

Written by a real Grok Build 1.0.116 (`d45bc0d81417`, npm `@xai-official/grok`) on 2026-12-24 UTC, in a tmux pane with a scratch
`HOME`, no network beyond loopback, a throwaway API key and a local stand-in for the model and its `/v1/models` list. No xAI
account or model took part, so model names and replies are the stand-in's; the screens and files are Grok Build's own.

- `*.txt`: the last rows of `tmux capture-pane -p` of each state (100 columns; `narrow-*` 44 columns). `draft`, `suggestion`
  and `scrollback` keep their styling (`-e`), which is what tells a draft from Grok's italic suggestion. `menu-loose` is
  `/model bet` with no model of that name: the menu highlights "Fixture Beta", and Enter switched to it.
- `config.toml` (the run's), `summary-fresh.json` and `summary-switched.json` (the session's record before and after
  `/model alpha low`), with the scratch `HOME` written as `/home/fixture`.
- `models_cache.json`: the list Grok fetched from the stand-in, cut to the fields the companion reads.

The same run showed that Grok saves every switch as `[models] default` and `default_reasoning_effort`, has no session-only
switch, and applies `/model` typed during a turn from the next request.
