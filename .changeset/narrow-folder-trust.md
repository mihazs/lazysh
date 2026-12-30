---
"@lazysh/client": patch
---

fix(agents): answer Claude Code's folder trust page in a pane 32 columns wide

The page's footer wraps onto a second row in a pane that narrow, so the Agent view read it as unhandled and sent
nothing. It is now a card with the usual second tap. On managed Herdr this needs the updated guard too.
