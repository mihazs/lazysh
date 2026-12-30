---
"@lazysh/client": patch
---

fix(agents): keep the display awake on Windows when the app content holds keyboard focus

On Windows, **Keep display awake while this board is open** could be refused with "Keep awake requires a
visible, focused board." even though lazysh was in front, for example after minimizing and restoring the
window, and then stayed off until you turned it off and on. The check now asks Windows which window is in the
foreground. The setting is still off by default.
