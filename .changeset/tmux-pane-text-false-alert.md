---
"@lazysh/client": patch
---

fix(notifications): stop pane text from raising a false "multiplexer stopped" alert

A pane that showed the line `%exit server exited unexpectedly`, such as a log or source file, could be read by the app's tmux control connection as tmux reporting a lost server. Only tmux's own notice now raises the alert.
