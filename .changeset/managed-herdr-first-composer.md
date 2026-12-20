---
"@lazysh/client": patch
---

fix(agents): write and send the first prompt natively in a new managed Herdr agent before it reports

A managed Herdr pane running Claude Code or Codex that has not reported a session yet now shows a native editor for that exact pane and terminal. The first prompt is staged and committed once into the agent's empty editor, only while the running guard advertises prompt streaming and proves the runtime; a replaced runtime, a dialog or a non-empty editor writes nothing. The unresolved first prompt is kept on this device across a reload and a reconnect and blocks a second attempt, and when the same runtime reports its session the field, focus, draft and the unresolved receipt move to its conversation. A guard that cannot stream keeps the whole draft and says why.
