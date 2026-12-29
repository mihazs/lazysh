---
"@lazysh/client": patch
---

fix(agents): keep a draft typed before the first report when the app was closed

If the agent reported while the app was closed, the text typed before that report now appears, unsent, in the
conversation's Agent composer the next time it is shown, so it can be edited, sent or deleted.
