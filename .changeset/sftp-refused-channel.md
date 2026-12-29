---
"@lazysh/client": patch
---

fix(ssh): keep a host without SFTP connected

A host that refuses the SFTP subsystem no longer loses its connection after repeated file requests. LazySH closes the refused channel, asks only once per connection and says that SFTP is disabled on the host.
