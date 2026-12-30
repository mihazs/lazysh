---
"@lazysh/client": patch
---

fix(agents): ask for a second tap on risky first-run choices in a phone-width pane

A pane narrow enough to wrap Claude Code's warning sent "Yes" on the API key approval, and "Enable selected" on the project MCP list, with one tap. The Bypass Permissions warning, wrapped the same way, was read-only text; it is a card with its confirm row again.
