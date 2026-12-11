---
"@lazysh/client": patch
"@lazysh/agent": patch
---

fix(agents): show OpenCode response and tool failures natively in Agent view

Recorded provider/authentication and opaque tool failures use native status and failed-tool cards, including older companion placeholders. Raw private provider error objects remain unavailable, and the user is not directed to Terminal or automatically retried.
