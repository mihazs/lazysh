---
"@lazysh/client": patch
"@lazysh/agent": patch
---

fix(agent): notify each OpenCode or Kimi Code request asked back to back

A second question or approval that arrived with nothing reported in between was taken for a retry of the first and raised
no inbox row or push notification. The provider's request ID now tells them apart, and a repeated report of one request
still notifies once. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.
