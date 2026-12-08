---
"@lazysh/client": patch
---

test(android): open Jump To and jump windows on an owned rmux 0.11.0 display through the real Android UI

The `native-android-terminal-rmux` job now installs the pinned rmux 0.11.0 release, and its Android case opens Jump To on the attached rmux session, checks that the displayed window carries the one Current marker, jumps to the other window and detaches and reattaches on it. The host checks that the original server and panes survived. Test-only; no behaviour changes.
