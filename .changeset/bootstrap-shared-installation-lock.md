---
"@lazysh/client": patch
---

fix(companion): the host bootstrap and the host's own update share one installation lock

Updating a companion that has no `update` command through the app and running `lazysh-agent update` on the same host at the same time could replace the companion twice. The bootstrap now takes the installation lock the agent holds and answers "Another update is running on this host" while an update runs. A host with neither `flock` nor `perl` keeps the old protection against another bootstrap only.
