---
"@lazysh/agent": minor
---

feat(hooks): manage Claude Code hooks on Windows hosts in the shell-free exec form

On a Windows host `lazysh-agent hooks status`, `install` and `remove` now manage Claude Code. The hook is written in Claude Code's exec form (`command` is the absolute `lazysh-agent.exe` path and `args` is `["ingest", "--agent", "claude"]`), so no Git Bash or PowerShell quoting is involved and a path with spaces, an apostrophe or non-ASCII characters works. `hooks preview` reports `binaryBinding: currentExecutable` and the `shell-free-exec` dialect for Claude Code there. Codex, Droid, Gemini CLI, Cursor CLI and GitHub Copilot CLI stay preview-only on Windows. Needs a Claude Code release that supports `args`.
