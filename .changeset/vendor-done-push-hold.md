---
"@lazysh/client": patch
---

feat(agent): hold the done notification of Codex, OpenCode, Grok Build and Gemini CLI while work runs

Update the host companion to get this. A session whose turn ended with a sub-agent (or a Grok Build background command) still running no longer sends "done" until that work ends, its agent process exits, or an hour has passed, as Claude Code sessions already did.
