---
"@lazysh/client": patch
---

fix(agents): keep Send working after a new managed Herdr agent reports its first prompt

A background pane check could make the app refuse the connection to the conversation the agent had just reported, leaving the sent prompt awaiting confirmation and Send disabled until a manual reconnect. The connection now waits for that check to finish. Input still is refused as busy while another write is in progress.
