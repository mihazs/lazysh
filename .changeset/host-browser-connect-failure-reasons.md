---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(browser): say why an attach to your browser could not connect instead of calling it a refusal on the host

A browser that quit after it was listed, a closed port and an answer that is not the browser now end the attach with their own messages, in English, Portuguese and Spanish. "Refused on the host" is shown only when the browser itself said no.
