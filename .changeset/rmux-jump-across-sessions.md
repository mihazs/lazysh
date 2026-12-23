---
"@lazysh/client": patch
---

fix(rmux): follow Jump To across rmux sessions and offer it in local sessions

After a jump to another session, rmux 0.11.0 was still reported at the session it was attached to, over SSH, Mosh and on this device. A Linux local rmux 0.11.0 session now also shows Jump To and accepts confirmed Agent view input.
