---
"@lazysh/client": patch
---

fix(agents): stop Antigravity from silently cutting a very long message

Antigravity cuts off a user message near 192,000 bytes and answers as if it had read all of it. The Antigravity
conversation in the Agent view now holds Send off above 191 KB and keeps the whole message in the box.
