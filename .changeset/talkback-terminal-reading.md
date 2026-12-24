---
"@lazysh/client": patch
---

fix(accessibility): let TalkBack read terminal rows by touch and stop it repeating old output

With TalkBack on, touching a terminal row now reads it, steady output is read once instead of from the start each time, and lines added together are read in order. A session that uses the Native engine also waits for long output to be spoken before queuing more.
