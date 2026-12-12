---
"@lazysh/client": patch
---

fix(agents): mirror long Claude Code drafts without pasted-text tokens

Mirror multi-line and long visible Claude drafts in bounded literal chunks, reading each exact prefix back before writing the next. Respect the editor's measured soft-wrap margin and keep larger clipped or unverifiable drafts native without starting a partial paste; Send is held during mirroring.
