---
"@lazysh/client": patch
---

feat(terminal): type a tapped snippet straight into the terminal instead of opening the composer

Tapping a snippet on the toolbar's Snippets page now pastes its text into the terminal without pressing Enter, so the soft keyboard and the toolbar page stay as they are. Snippets are no longer edited before sending; Compose still works for text you want to review first, and an open Compose draft is never overwritten.
