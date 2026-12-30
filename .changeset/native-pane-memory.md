---
"@lazysh/client": patch
---

fix(terminal): return a hidden or closed native terminal pane's memory to the system

With the Native engine on Linux, the memory a pane's renderer freed stayed with the allocator. It now goes back to the system when the renderer stops.
