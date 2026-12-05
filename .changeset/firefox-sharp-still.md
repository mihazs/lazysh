---
"@lazysh/agent": patch
---

perf(browser): send one sharp still of the host Firefox page when it stops changing

A page in the host Firefox that has stopped changing is captured once at JPEG quality 90 (when the quality ladder's rung is lower) and sent as a frame, then watched at the rung's quality again. Sharpening applies to automatic quality. Pinned quality keeps its chosen rung. The interaction boost and the CPU measurement on a quiet host of #1717 are still open.
