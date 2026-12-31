# Recorded mode changes

Each file is from one session of the real CLI, driven in tmux through mode changes on 2026-12-23 (or the date in its row) in an empty folder with an
isolated home and no network: the model behind it was a local stand-in that answers `Done.`, so no account was used. Only the
records the companion reads for the header are kept; system prompts, host paths and token accounting are removed, Claude Code's
`parentUuid` links are rejoined over the removed records and Codex's `history_mode` is dropped. `agent_modes.rs` reads them.

| File | Agent | Changes driven |
| --- | --- | --- |
| `claude.jsonl` | Claude Code 2.1.354 | auto, Shift+Tab to accept edits, then to plan |
| `codex.jsonl` | Codex 0.180.0 | Shift+Tab to Plan and back, `/permissions` to Full Access, Plan |
| `opencode.jsonl` (`session_message` rows) | OpenCode 2.6.7 | Shift+Tab from build to plan and back |
| `copilot.jsonl` | GitHub Copilot CLI 1.0.129 (`COPILOT_OFFLINE`) | interactive, plan, autopilot with Allow All |
| `grok-updates.jsonl`, `grok-events.jsonl` | Grok Build 1.0.116 | always-approve on and off, then plan |
| `kimi-code.jsonl` | Kimi Code 2.11.0 | manual, plan mode on and off, `/yolo`, `/auto` |
| `qwen-code.jsonl` (2026-12-31, the text of the permission reminder removed) | Qwen Code 0.35.1 | default, Shift+Tab to auto-accept edits, YOLO and plan, then an approved plan that returns to default inside the turn |
