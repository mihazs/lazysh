---
"@lazysh/client": patch
---

fix(agents): switch Codex Session status tabs in Agent view on stock Herdr and Zellij

Agent view now opens Codex `/status` on Zellij and moves between Overview, Configuration and Session with Left and Right on stock Herdr and Zellij. The pane is read again right before the arrows and nothing is written unless it still shows the same status panel once.
