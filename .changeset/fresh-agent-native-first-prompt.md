---
"@lazysh/client": patch
---

fix(agents): write and send the first prompt natively in a fresh agent pane that has not reported yet

A tmux pane started as `claude` or `codex` itself shows a native editor before the agent reports. The one first prompt is staged and committed only into that agent's exact empty editor, and only for the same process. A replaced process, a shell-started pane or a held dialog writes nothing. When the agent reports, the same field, focus, caret and draft move to its conversation.
