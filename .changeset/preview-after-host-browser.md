---
"@lazysh/client": patch
---

fix(browser): opening Preview or another tool after the Host browser no longer freezes the app

Once the Host browser had been opened in a session, choosing Preview, Files or Diff made the screen glitch until the app was restarted, because the kept Host browser and the tool shared one React key and each render replaced the other. The Host browser now has its own key, stays running while the other tool shows, and is not restarted.
