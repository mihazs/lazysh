---
"@lazysh/agent": patch
---

perf(host-browser): let Chromium 154+ encode one screencast frame per delivery slot

The relay starts the screencast with one frame in flight and the browser's last-frame buffer, and acknowledges each frame when it is sent to the device. Data saver encodes and pipes a fraction of the frames while the final repaint still arrives. Older Chromium keeps the existing pacing.
