---
"@lazysh/client": patch
---

fix(android): keep the native terminal running when Android takes its window back

With the native terminal engine, a window taken back before the app was told could crash the renderer while it recovered or resized. It is now refused, and the session draws on its next surface.
