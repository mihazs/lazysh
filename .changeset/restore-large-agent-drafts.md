---
"@lazysh/client": patch
---

fix(agents): restore large unsent drafts after reopening Agent view

Native drafts now use IndexedDB when available, so the localStorage quota no longer prevents the app from restoring large text. Existing drafts migrate when the database commits. The Agent view preserves its existing send safeguards and reports browser storage failures.

When Agent view follows the latest turn, it stays there as the composer restores a saved draft. Readers who have scrolled up keep their place.

Pasting text starts the durable write immediately, so an ordinary reload during the typing debounce can recover the complete draft.
