---
"@lazysh/client": patch
---

fix(agents): verify clipped Claude drafts before sending once

The native composer asks the tmux host to prove a clipped mirrored draft before submitting. A changed or unreadable draft stays in the composer without another paste.
