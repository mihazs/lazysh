---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): show a part of a message that lazysh cannot read as a Not shown natively line

A new kind of content inside a known message, such as a server-side tool use, was dropped without a trace. The line names the part's type only; its content stays on the host. Signatures, encrypted or redacted reasoning and Claude Code's loaded-tool references stay hidden.
