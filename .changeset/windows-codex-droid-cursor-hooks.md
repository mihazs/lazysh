---
"@lazysh/client": minor
---

feat(hooks): install Codex, Droid and Cursor CLI hooks on Windows hosts

`lazysh-agent hooks status`, `install` and `remove` now manage Codex, Droid and Cursor CLI on a Windows host, and
the Hooks panel offers them there. This changes a default: these three were print-only on Windows. Codex still
asks you to review and trust the new hooks.
