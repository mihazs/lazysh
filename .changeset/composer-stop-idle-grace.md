---
"@lazysh/client": patch
---

fix(agents): disable composer Stop as soon as a turn ends

The Stop button can stay visible briefly to avoid flicker, but it no longer sends input after a turn ends. A new turn needs its own confirmation.
