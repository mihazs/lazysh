---
"@lazysh/client": patch
---

feat(accessibility): TalkBack announces the end of long output and reads native rows by touch

On Android, output longer than 20 lines no longer goes silent until the next key press: the number of changed lines and
the last ones are spoken. In a native session that TalkBack was turned on for, touching a row now reads it.
