---
"@lazysh/client": patch
---

fix(host-browser): turning Control off during Select no longer leaves the mouse button held

A Select drag is now sent to the host browser when your finger lifts, so the host never holds a pressed button when you turn Control off, pinch or cancel mid-drag. The selection appears when you lift your finger, not while you drag.
