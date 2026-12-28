---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): show a failed or sign-in MCP server as a line in Claude Code conversations

The Agent view names the MCP servers Claude Code recorded as failed to connect or waiting for sign-in. A healthy startup adds nothing, and only server names leave the host. Update the app together with the host companion: an app without this change refuses a conversation page that carries the new lines. Codex, OpenCode, Copilot CLI, Gemini CLI and Qwen Code save no server state in the checked versions.
