---
"@lazysh/client": patch
---

fix(terminal): say how an SSH session ended instead of only "Session closed"

The ended-session notice now names the remote program's exit status or signal, says when the connection to
the host was lost, and says when the host closed the session without an exit status. Closing a tab yourself
is unchanged.
