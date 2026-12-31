---
"@lazysh/client": patch
---

fix(devices): refuse an Android screenshot touch after the device rotated or changed its screen size

A tap or swipe on a captured screen now carries that screen's size. When the display changed since the
capture, nothing is touched and input waits for a new capture. Each gesture reads the display size
first, so it takes a little longer. A host with an older companion keeps the previous behavior.
