---
"@lazysh/client": patch
---

fix(voice): let dictation open the microphone in the Linux desktop app

**Record speech** failed with a permission error on Linux, so no dictation engine could record there. The app's own window now gets the microphone when you start a recording; preview pages shown from a host still cannot ask for it.
