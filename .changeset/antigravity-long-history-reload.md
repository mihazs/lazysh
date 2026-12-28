---
"@lazysh/client": patch
---

fix(agents): keep an Antigravity conversation open when its history is too long to reload

Reload conversation history ended the conversation when the replay was over the size limit. It now stays open and says
the history could not be reloaded. Hosts need the updated companion.
