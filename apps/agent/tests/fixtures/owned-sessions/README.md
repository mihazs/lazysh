# Owned Qwen Code, Crush and OpenClaw sessions

Recorded on 2026-12-24 on Linux x64 by running the public releases in an empty home directory with no network, against a local scripted OpenAI-compatible model (no account, no real model). Each session is one prompt, `list the files`, one reasoning and shell tool call, its result and a final reply.

| Fixture | Release | Command | Stored at |
| --- | --- | --- | --- |
| `qwen-code.jsonl` | `@qwen-code/qwen-code` 0.31.0 | `qwen -p` | `~/.qwen/projects/<project>/chats/<session>.jsonl` |
| `crush.sql` | `@charmland/crush` 1.1.0 | `crush run` | `<project>/.crush/crush.db`, listed in `~/.local/share/crush/projects.json` |
| `openclaw.sql` | `openclaw` 2026.12.19 | `openclaw agent --local` | `~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite` |

Edits to the recordings: host paths became `/work`; the injected permission prompt in the Qwen Code file was shortened; the SQL files keep only the columns the reader uses; OpenClaw's two compressed rows (runtime context and system prompt, not conversation) have a one-byte body.
