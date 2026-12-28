---
"@lazysh/client": patch
---

fix(multiplexer): attaching to a listed Herdr session no longer starts a new one if it just stopped

Reconnect, restore and attaching to a listed session now use the connect-only `client` mode of the host's own Herdr, so Herdr shows its connection error instead of creating an empty session with the same name. Opening a new named Herdr or Zellij session from a local terminal now creates it.
