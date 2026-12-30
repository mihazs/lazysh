---
"@lazysh/client": patch
---

fix(zellij): stop Jump To and tab lists failing when Zellij drops one of its own replies

Zellij 0.45.1 can cut off a command it just started, which showed up as "no attached client", "empty client list", "unreadable tab list" or "There is no active session!". lazysh now asks again, up to five times, when a read comes back empty or Zellij found no session to send to. A jump is still refused unless exactly one client is attached.
