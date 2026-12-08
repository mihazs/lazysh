---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): the Agent view model badge follows a model change made in the agent's TUI

A `/model` change in Codex now shows on the badge at once instead of after the next prompt, and Codex's reasoning effort shows again on 0.174. After the app switched the model from the badge, a later change in the TUI always replaces what the app read back, also when it returns to the earlier model. Claude Code's `/model`, `/effort` and model dialog already showed at once; its model picker shortcut (Alt+P) writes no record, so it still shows with the next reply.
