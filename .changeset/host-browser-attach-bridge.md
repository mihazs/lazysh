---
"@lazysh/client": minor
---

feat(browser): the app can list the browsers on the host that it may attach to and open one of them

The app asks the host for the Chrome or Chromium the user already runs and starts a view of the one the user picked, after the user acknowledged what that exposes. The view says when the browser is waiting for approval on the host's screen and names why an attach ended. The app does not offer this yet: no screen uses it, and nothing changes for the managed browser or any default.
