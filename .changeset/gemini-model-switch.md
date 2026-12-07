---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): switch the Gemini CLI model from the Agent view's model badge

Tapping the badge on a Gemini CLI session lists Auto and the models Gemini offers, read from its own `/model` dialog when the picker opens, and applies the one you tap for that session only; the saved default in `~/.gemini/settings.json` is not touched. Gemini CLI has no reasoning-effort setting, so the picker shows no Effort section and says why. Gemini must be idle (not answering and with no draft) and on tmux; otherwise the picker offers Retry or the badge stays read-only with its reason.
