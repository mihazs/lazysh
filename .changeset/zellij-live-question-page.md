---
"@lazysh/client": patch
---

fix(agents): keep Claude questions on the live page in Zellij

Agent View follows the page of a recorded question while Zellij still reports Working. Answer submission still waits for the pane to report that it needs input.
