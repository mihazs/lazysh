---
"@lazysh/client": patch
---

feat(notifications): report an unexpectedly lost tmux server to the host's relay

When the tmux server behind an SSH display ends with tmux's "server exited unexpectedly" notice, the app asks the host companion to queue one multiplexer-failure alert over the still-open SSH connection. A clean detach, a closed connection or a disconnect from the app is never reported.
