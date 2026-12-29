---
"@lazysh/client": patch
---
fix(agents): send your first prompt even when the host is busy while the composer connects

The composer now retries by itself instead of leaving Send disabled with a "Message not sent" notice for a message you never sent.
