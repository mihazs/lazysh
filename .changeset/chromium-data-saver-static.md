---
"@lazysh/agent": patch
---

fix(browser): show static Chromium pages and isolated changes with Data saver

Data saver keeps its frame size, JPEG quality and device frame rate. The host can encode more intermediate frames on animated pages because the relay now keeps the latest repaint.
