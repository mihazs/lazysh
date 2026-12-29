---
"@lazysh/agent": patch
---

fix(agents): show Antigravity sessions and drop OpenCode's "default" effort

Reports from Antigravity CLI 1.4.7 hooks were ignored, so its sessions showed no state, notification or model. An OpenCode session without a model variant no longer shows the effort "default", and choosing a model without an effort is no longer reported as not confirmed. Update the host companion to get it.
