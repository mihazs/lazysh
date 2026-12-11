---
"@lazysh/client": patch
---

fix(agents): retain large native composer drafts without clipping

The Agent composer no longer cuts off typed or pasted text, discards large saved drafts, or rejects attachment insertion at a fixed character count. If draft storage is full, recent changes stay in the current app page and a warning remains until storage can be updated. Existing transport byte limits still apply, with a native retained-draft notice rather than a request to use Terminal.
