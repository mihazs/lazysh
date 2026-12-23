---
"@lazysh/client": patch
---

fix(tmux): keep Jump To when a busy host drops the attach handshake

On a loaded host, tmux could discard the line that identifies a newly attached terminal before SSH had read it, so the session opened without Jump To. The attach shell now waits for lazysh to read that line before it starts tmux.
