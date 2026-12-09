---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(browser): end the host browser relay when the browser stops reading its pipe

A Chrome that stays alive but stops reading its command pipe no longer holds the relay, and so the session, until it dies: the write gives up after 5 seconds, the session closes with `BrowserStalled` ("The browser on the host stopped responding and was ended.") and the browser is killed.
