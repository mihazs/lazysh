---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): show hook, skill, loaded-file and sub-agent lines in the Agent view

A Claude Code conversation now shows what its screen draws for hooks (a message, a failure, a problem, a stop, a timeout, a permission decision), for skills (loaded, available, restored) and for files it loads (read, listed, referenced, instructions loaded). A GitHub Copilot CLI session shows when a background sub-agent finishes or fails. What Claude Code says after its last answer now shows at once instead of at the next prompt.

Update the app and the host companion together: an app without this change refuses a conversation that holds one of the new lines.
