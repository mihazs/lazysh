---
"@lazysh/client": minor
---

feat(browser): attach the Host browser to a browser you already have open

The Host browser tool has an Attach to your browser button. It lists the Chrome or Chromium the host runs with remote debugging on, shows what attaching exposes and asks you to acknowledge it, waits while you allow the connection on the host's screen, then lists that browser's tabs so you can switch between them or open a new one. Detach leaves your browser and its tabs as they were; the app never closes your tabs. Without a debuggable browser the screen shows how to start Chrome or Firefox with remote debugging, with copy buttons. The blank managed session is unchanged.
