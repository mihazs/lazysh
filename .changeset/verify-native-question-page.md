---
"@lazysh/client": patch
---

fix(agents): wait for the next native question page

Agent view keeps the last confirmed question visible when it cannot read the next page. It waits for the Claude Code review screen before sending Submit answers.
