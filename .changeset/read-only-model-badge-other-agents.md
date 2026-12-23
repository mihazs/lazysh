---
"@lazysh/client": patch
---

fix(agents): show a read-only model badge for Cline, Copilot, Kimi, Droid, Cursor, Amp and Pi

The Agent view now says the model cannot be changed from here for these agents. The Cline badge, which never appeared because
the host reports the agent as "Cline CLI", shows again with the model and effort Cline's settings name.
