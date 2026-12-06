---
"@lazysh/client": minor
---

feat(browser): the companion can attach to a Firefox that is already running

`lazysh-agent host-browser discover` now lists a Firefox the user started with `--remote-debugging-port`, and an `open` with an acknowledged `attach` id connects to it over WebDriver BiDi. It shows the browser's open pages, switches between them and navigates, closes only the pages it opened, and ends its session and clears the page size when the view ends, leaving Firefox as it found it. A Firefox that already holds a BiDi session is reported as busy and is never restarted. The app does not offer this yet. Nothing changes for the managed browser.
