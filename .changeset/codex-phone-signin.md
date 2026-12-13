---
"@lazysh/client": patch
---

fix(agents): show Codex sign-in choices at phone terminal widths

Agent view reads both sign-in choice pages at narrow widths, including wrapped headings, labels and descriptions. It preserves the terminal rows that guard each key.
