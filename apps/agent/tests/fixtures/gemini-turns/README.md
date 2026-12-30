# Recorded Gemini CLI turns: one finished, one interrupted

Written by a real Gemini CLI 0.74.1 (npm `@google/gemini-cli`) on 2026-12-30 UTC in a tmux pane with a scratch `HOME`, a network
namespace with loopback only, a throwaway API key and a local model stand-in (`GOOGLE_GEMINI_BASE_URL`) that streams slowly.

- `hooks.jsonl`: the hook input of `SessionStart`, a finished turn (`BeforeAgent`, `AfterAgent`) and a second turn's `BeforeAgent`.
  Esc interrupted that second turn and Gemini ran no hook for it.
- `session.jsonl`: the session file after Esc. The injected session context's folder listing is removed; paths are fixtures.

The same run showed that Esc cancels a running turn and keeps the text in the input box.
