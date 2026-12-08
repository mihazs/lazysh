---
"@lazysh/agent": patch
---

fix(agents): follow a Codex conversation after a rewind in its TUI

When Codex rewinds a conversation (Esc Esc, pick a prompt, edit, resend) it starts a new rollout file for the same session. The companion now accepts that file as the session's new transcript instead of marking the session ambiguous, reads a rollout that continues one of those files, and takes the newest rollout of a thread when Herdr names it. Any other change of reported path stays ambiguous. Claude Code rewinds were already read as the branch the TUI shows; a recorded session now holds that.
