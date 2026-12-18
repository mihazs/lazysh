---
"@lazysh/client": patch
---

fix(agents): show Codex's actual prompt limit in borderless Agent view sessions

When Codex itself refuses a prompt, the composer keeps the full draft and reports the runtime limit instead of showing only a delivery receipt. A narrow editor can wrap the warning across rows without hiding the actual limit.
