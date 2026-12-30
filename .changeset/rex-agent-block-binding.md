---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(rex): bind agent reports and approvals on a Linux host to the exact Rex block they come from

A permission request from an agent in a Rex block now names that block, and a notification tap goes to the tab attached to it. A hook in a block no longer reports the Herdr pane or launched terminal that the Rex server was started from. Update the app and the host companion together. The Agent view does not follow an agent on a Rex tab yet, and there is no agent input there.
