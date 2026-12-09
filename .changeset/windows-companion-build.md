---
"@lazysh/agent": patch
---

fix(browser): build the companion for Windows again

The Windows companion no longer fails to compile because of the host browser relay's kept-profile close, which only exists on Linux and macOS. Windows behavior is unchanged: it still has no host browser relay.
