---
"@lazysh/client": minor
---

feat(agents): keep the Agent view's mode chips current, and show them for GitHub Copilot CLI

The header showed an old or no mode in several cases found by driving the real CLIs. It now follows the mode each Claude Code prompt was sent in and the one the mode button reads back, a Codex Shift+Tab or `/permissions` change before the next turn, Kimi Code's Plan mode and Grok Build's always-approve. GitHub Copilot CLI panes now show their mode, permission mode and model. Update the companion to get these.
