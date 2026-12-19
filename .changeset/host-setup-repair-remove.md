---
"@lazysh/client": minor
"@lazysh/agent": minor
---

feat(client): repair a host's setup after a companion update and remove lazysh from a host

After a host's companion is updated, the app re-runs its setup repair, so the browser shim and the hooks you opted into work again without a click. Settings, General, Sign-in on hosts, now shows "On this host" for a host lazysh set up, with Repair when part of it went stale and "Remove lazysh from this host", which puts your shell startup files back byte for byte and removes only the hook entries lazysh added. A separate, unticked choice also deletes the companion from the host (`lazysh-agent uninstall --purge`). Nothing changes on a host that never opted in.
