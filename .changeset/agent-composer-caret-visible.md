---
"@lazysh/client": patch
---

fix(agents): keep the line being typed visible when a long Agent composer draft grows

The Agent view composer no longer scrolls back to the top of a draft taller than the field each time you type; the last line stays in view above the keyboard.
