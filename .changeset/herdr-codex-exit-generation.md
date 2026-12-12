---
"@lazysh/client": patch
---

fix(herdr): preserve the active Codex session when an earlier process exit arrives late

Managed Herdr on Unix associates Codex session reports with the verified pane process. A detected exit clears the session for its own process generation.
