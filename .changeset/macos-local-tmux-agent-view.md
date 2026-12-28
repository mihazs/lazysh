---
"@lazysh/client": patch
---

feat(agents): show local tmux agents in the Agent view on macOS

The Agent view of a local tmux terminal on macOS listed no report, because the tmux server could not be identified there. Both the app and the companion now identify it, so reports of the attached server appear, and approval requests from a macOS tmux pane can open their terminal. Update the companion to get it.
