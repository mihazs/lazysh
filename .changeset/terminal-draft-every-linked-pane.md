---
"@lazysh/client": patch
---

feat(agents): share the Terminal draft in Zellij, RMUX and launched agent terminals

The Terminal composer now shares its unsent draft with the Agent composer in a Zellij pane (while this terminal is the only client attached to the session), an RMUX pane and a terminal that New agent launched without a multiplexer, as tmux and Herdr panes already do. An image attached in the Agent view can be previewed in the Terminal composer until the app is closed. Sending a shared draft now reads the pane again first, so a pane switched with the multiplexer's own keys no longer receives the previous pane's draft. No default changes.
