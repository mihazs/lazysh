---
"@lazysh/client": minor
---

feat(agents): read every agent dialog into one typed model with danger levels, exact keys and a screen registry

The Agent view now reads a dialog an agent has open into one typed description: a list, a check list, a text box (with API keys, tokens and codes marked secret) or an unknown screen shown as the terminal draws it. Each option carries a danger level (Bypass Permissions, Codex Full Access, every future MCP server and a folder that loads hooks are dangerous) and the keys that choose it. Recorded Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2 screens are registered per version so a vendor redraw is caught before a card disappears. No visible change yet: the cards and the dock that use the model follow.
