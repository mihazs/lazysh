---
"@lazysh/client": patch
---

test(android): make owned tmux clipboard and AUTO fallback consent checks deterministic

The owned tmux input fixture waits for a stable keyboard and viewport before its real clipboard consent touch. The owned AUTO fallback test explicitly records a host-specific declined setup preference before verifying the original SSH transport, shell and fallback notice. Production consent defaults are unchanged.
