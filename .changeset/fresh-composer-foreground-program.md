---
"@lazysh/client": patch
---

fix(agents): keep a new agent's message box while another program holds its pane

In a freshly started Claude Code or Codex pane on tmux, the Agent view's message box kept losing focus and caret after the agent's first report if another program, such as an external editor, took the pane for a moment.
