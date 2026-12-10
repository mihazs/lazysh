---
"@lazysh/client": patch
---

fix(zellij): distinguish unreadable client lists from unattached sessions

Jump To only accepts a recognized client listing and refuses an unreadable response without sending a tab jump. A valid zero-client response and the multi-client refusal retain their existing behavior.
