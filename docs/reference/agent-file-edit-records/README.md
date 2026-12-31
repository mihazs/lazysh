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
GROK_DIR=~/tmp/grok ./record.sh grok-build ...                    # `brotli -d` of @xai-official/grok-linux-x64/bin/grok.br, executable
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

## Goals

For [#2087](https://github.com/mihazs/lazysh/issues/2087): `goals.py` drives `/goal` in the same sandbox and keeps what
the CLI stores after each step, into `apps/agent/tests/fixtures/goals/`.

```sh
./record.sh claude-code-goal ../../../apps/agent/tests/fixtures/goals   # the installed Claude Code 2.1.354
./record.sh codex-goal ...                                           # the installed Codex 0.180.0
./record.sh opencode-goal ...                                        # the installed OpenCode 2.6.7
KIMI_DIR=~/tmp/kimi ./record.sh kimi-code-goal ...                   # holds `npm install @moonshot-ai/kimi-code` (2.11.1)
GROK_DIR=~/tmp/grok ./record.sh grok-goal ...                        # holds the `grok` binary of 1.0.122
```

The `grok` binary ships Brotli-compressed as `bin/grok.br` in npm `@xai-official/grok-linux-x64`. In Grok Build the
pause is Ctrl+C: what is typed while a turn streams waits for it to end. Its evaluator and verifier sub-agent are scripted
too, as is Claude Code's goal evaluator; Claude Code has no goal pause. The Codex 0.180.0 TUI sent `/goal <objective>` to
the scripted model as a message and recorded no goal, so `codex-goal` makes a client's `thread/goal/set` and `clear`
requests over `codex app-server`; the agent completes the goal with its own tool. Its recording also holds the thread's
`goals_1.sqlite` row after each step. `recorded_goals.rs` compares what the companion reads with `projection.json`, which the client test renders.

## File changes, versions

Recorded with Claude Code 2.1.354, Codex 0.180.0 (`gpt-6.3-astra` for `codex`, `gpt-5.5` for `codex-shell`),
OpenCode 2.6.7, Gemini CLI 0.74.1, Kimi Code 2.6.3, Pi 1.12.0, GitHub Copilot CLI 1.0.129, Kimi CLI 1.51.0 (the
last release before it was retired) and Grok Build 1.0.122 on Linux x64. Not recorded: Cursor CLI, Amp and Droid (each
needs a signed-in account), Antigravity (a Google sign-in), jcode, OMP, Hermes, Qoder, Omo, Senpi and Devin.

## Grok Build prompts

For [#5666](https://github.com/mihazs/lazysh/issues/5666): `GROK_DIR=~/tmp/grok ./grok_prompts.py ../../../apps/agent/tests/fixtures/grok-prompts`
records cancelled, failed, multi-block and `/goal` prompts from Grok Build 1.0.122 in its own sandbox.

## Claude Code rewind restore screens

`./record.sh claude-rewind <output directory>` drives the installed Claude Code through `/rewind` with the same scripted model
(`rewind.py`) and tmux. It writes `claude-<version>-rewind-summary.json`, the fixture in `apps/client/src/test/agentDialogs/`
read by the Vitest and Rust tests.

What 2.1.354 does, at 100×40 and 42×24:

- A highlighted **Summarize from here** or **Summarize up to here** row is a text field for optional context. The text replaces
  `add context (optional)`, stays on its row when the highlight moves, and wraps beside the label on a narrow pane. A typed digit on any
  other row would choose that option, so lazysh pastes the context and reads it back before Enter.
- Esc on the restore page goes back to the list and drops the context.
- Enter shows `Summarizing…` with `esc to cancel`. Esc there returns to the input box with nothing compacted. A failed request shows
  `✘ Couldn't summarize:` and takes Esc.
- After **from here** the chosen prompt is back in the input box; after **up to here** the box is empty. The session file gains a
  `compact_boundary` record and an `isCompactSummary` record whose `summarizeMetadata.direction` is `from` or `up_to`.
- A restore page taller than the pane is cut at the bottom. PageDown scrolls it, which can put the `Rewind` title off the top.
