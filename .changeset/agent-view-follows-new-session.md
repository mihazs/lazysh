---
"@lazysh/client": patch
---

fix(agents): the Agent view follows the new conversation after /new or /clear

After `/new` or `/clear` the Agent view no longer keeps showing the previous conversation: a session that starts in a pane takes the pane from the finished sessions of the same agent, so the view shows the new conversation from its first prompt (Claude Code, Codex, Gemini CLI, Grok Build and OpenCode). The earlier session stays in the session list. Needs the updated companion.
