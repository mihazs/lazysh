---
"@lazysh/agent": patch
---

fix(browser): find a Chromium started with its own profile and a debug port when attaching

Attach to your browser listed nothing for a Chromium started with `--user-data-dir` and `--remote-debugging-port`, because Chromium rewrites its command line into one string. It is found now.
