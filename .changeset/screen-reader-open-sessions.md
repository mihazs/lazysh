---
"@lazysh/client": patch
---

fix(accessibility): notice a screen reader turned on while a terminal session is open

When you return to lazysh after turning on TalkBack or another screen reader, open terminal sessions now expose their rows to it without being reopened.
