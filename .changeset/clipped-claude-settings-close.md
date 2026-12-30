---
"@lazysh/client": patch
---

feat(agents): close Claude Code's Settings card from the Agent view when a small pane cuts it off

In a short, narrow pane (for example 40x40) Claude Code 2.1.354 draws Status and Config taller than the pane. The card now keeps Close settings on tmux and managed Herdr, and its tabs on tmux while the keyboard is on the tab strip. No default changes.
