---
"@lazysh/client": patch
---

fix(agents): send Antigravity messages longer than 32 KB

The Antigravity conversation in the Agent view no longer holds Send off for a message over 32 KB. This needs the updated
host companion; with an older one the message stays in the box and lazysh asks you to update it. A message whose turn
fails now returns to the box after you retry, and is not sent again by itself. After sending a message over 32 KB,
reloading or restoring that conversation's history is not offered.
