---
"@lazysh/client": patch
---

fix(browser): attaching to your browser never connects twice and refuses a server that is not the browser

Try again, a link opened in the host browser and a failed navigation no longer attach to your browser a second time, which raised another approval dialog on the host. The companion now checks the WebSocket accept key, lists a browser only when every listener on its port is yours, and reads its port file without following a link. Nothing changes for the managed browser.
