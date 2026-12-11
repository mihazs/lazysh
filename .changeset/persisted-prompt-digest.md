---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): preserve exact prompt receipts in bounded Claude Code and Codex history

Add an optional digest of the complete recorded user prompt before display clipping. Newest conversation pages and live updates retain exact identities without increasing displayed history limits; old companions remain readable.
