---
"@lazysh/client": patch
---
fix(terminal): keep an ended agent's draft out of the shell that reuses its pane

The Terminal composer shares the Agent draft only while the reported session still runs: a report that
ended, or whose process is gone, leaves the terminal with its own draft. The draft stays stored with its
conversation.
