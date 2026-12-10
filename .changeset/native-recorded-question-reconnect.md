---
"@lazysh/client": patch
---

fix(agents): keep native recorded question controls when input disconnects

Single supported pending questions retain their native options, checkbox selections and unsent text while the input binding is busy or disconnected. Reconnect does not send anything. Ambiguous or unsupported calls remain read-only in Agent view rather than directing users to Terminal.
