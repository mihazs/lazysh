---
"@lazysh/client": minor
---

feat(agents): search Claude Config, open its lists and switch Stats views in Agent view

On tmux, the Claude Settings card types a query into Claude Code's own Config search box and cycles the Stats date range. Config rows that open a list have a button, with Back to return, and Stats offers Overview and Models. Narrow and short panes of Claude Code 2.1.354 keep their controls, where they were read-only or disabled before. Managed Herdr gets the switches and lists on wide panes, but not the Stats views or typing.
