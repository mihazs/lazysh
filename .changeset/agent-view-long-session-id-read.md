---
"@lazysh/agent": patch
---

fix(agents): open a long Claude Code session in the Agent view instead of "InvalidArgument: operation failed"

A Claude Code session selected by its session id (Herdr and the live updates) failed with `InvalidArgument` once its transcript held more than 20,000 records, even though the same file opened by path. It now opens like that file does, and a transcript over the record limit reports `TooLarge`.
