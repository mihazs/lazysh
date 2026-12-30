---
"@lazysh/client": patch
---

fix(android): stop native terminal memory growing each time sessions are opened and closed

Each session's renderer ran on a new thread, and the Android emulator's graphics driver kept about 4.5 MiB for every one after it ended. Renderer threads are now reused. Seen on the emulator's software GPU; physical GPUs were not measured.
