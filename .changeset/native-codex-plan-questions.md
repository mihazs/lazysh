---
"@lazysh/client": minor
---

feat(agents): answer read-only Codex Plan mode questions in Agent view

On Linux with Codex 0.175.0 installed, start a separate read-only Plan mode conversation from Agent view and answer its blocking questions in the native question dock. The folder is reviewed before startup. Each answer applies only to the open request, and a pending question preserves the current composer draft. Earlier messages load on demand.
