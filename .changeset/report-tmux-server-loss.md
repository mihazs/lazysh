---
"@lazysh/client": patch
---

feat(notifications): report a tmux server that exited unexpectedly to the relay

When tmux itself reports that its server exited unexpectedly while an SSH terminal is attached, the app now asks the host companion to queue one multiplexer-stopped alert over the SSH connection that survived it, with a fixed ID so a retry notifies once. Clean detaches, closing the tab and dropped connections are never reported, and nothing is sent while relay delivery is off. Mosh and ET sessions are not covered yet.
