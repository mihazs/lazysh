---
"@lazysh/client": minor
---

feat(browser): the companion can attach to a Chrome or Chromium that is already running

`lazysh-agent host-browser discover` lists the debuggable browsers the user already runs, and the host browser relay accepts an `open` with an acknowledged `attach` id. It shows the browser's open pages, switches between them and navigates, closes only the pages it opened, and leaves the browser as it found it when the view ends. The app does not offer this yet. Nothing changes for the managed browser.
