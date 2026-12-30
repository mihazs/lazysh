# Recorded file changes per agent

For [#2088](https://github.com/mihazs/lazysh/issues/2088): the sessions under
`apps/agent/tests/fixtures/file-edits/` are written by the real CLIs while they edit, create, delete and rename files.
Only the model is scripted, so no account or sign-in is used.

```sh
./record.sh codex ../../../apps/agent/tests/fixtures/file-edits   # also claude-code, codex-shell, opencode
PI_DIR=~/tmp/pi ./record.sh pi ...                                # holds `npm install @earendil-works/pi-coding-agent`
COPILOT_DIR=~/tmp/copilot-linux-x64 ./record.sh copilot-cli ...   # node_modules/@github/copilot-linux-x64
KIMI_CLI_DIR=~/tmp/kimi-cli ./record.sh kimi-cli ...              # holds `venv` (`uv venv --relocatable`) and its Python
GEMINI_DIR=~/tmp/gemini ./record.sh gemini ...                    # holds `npm install @google/gemini-cli`
KIMI_DIR=~/tmp/kimi ./record.sh kimi-code ...                     # the unpacked kimi-code-linux-x64 release
```

`record.sh` runs `record.py` in a bubblewrap sandbox with no network, an empty `HOME` and a read-only `/usr`.
`record.py` answers the CLI's model calls with fixed tool calls, fails unless the four changes are on disk, and keeps
the session without system prompts and request dumps (a Codex `world_state` keeps only an empty `state`; Codex ordinals
are numbered again after that).

Then refresh what the companion projects, and check the cards:

```sh
UPDATE_PROJECTED=1 cargo test -p lazysh-agent --test file_edit_records
cd apps/client && npx vitest run src/AgentToolCard.records.test.tsx
```

Recorded with Claude Code 2.1.354, Codex 0.180.0 (`gpt-6.3-astra` for `codex`, `gpt-5.5` for `codex-shell`),
OpenCode 2.6.7, Gemini CLI 0.74.1, Kimi Code 2.6.3, Pi 1.12.0, GitHub Copilot CLI 1.0.129 and Kimi CLI 1.51.0 (the
last release before it was retired) on Linux x64. Not recorded: Cursor CLI, Amp and Droid (each needs a signed-in
account), Antigravity (a Google sign-in), Grok Build, jcode, OMP, Hermes, Qoder, Omo, Senpi and Devin.

## Grok Build prompts

For [#5666](https://github.com/mihazs/lazysh/issues/5666): `GROK_DIR=~/tmp/grok ./grok_prompts.py ../../../apps/agent/tests/fixtures/grok-prompts`
records cancelled, failed, multi-block and `/goal` prompts from Grok Build 1.0.122 in its own sandbox.
