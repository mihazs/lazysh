---
"@lazysh/client": patch
---

test(rmux): check that a copy in a real rmux reaches the device clipboard through OSC 52 consent

The two OSC 52 browser cases that ran against tmux now also run against the pinned rmux 0.10.0, and the multiplexer docs name the clipboard options rmux needs. No behavior changes.
