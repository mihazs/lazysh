---
"@lazysh/client": patch
---

fix(agents): choose a Codex rewind prompt in Agent view

The options menu opens a native chooser instead of switching to Terminal. Choosing and confirming a recent verified prompt reuses guarded rewind and readback; cancelling before confirmation sends nothing, and a retained draft or changed conversation holds further input.
