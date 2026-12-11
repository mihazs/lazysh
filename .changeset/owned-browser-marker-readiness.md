---
"@lazysh/agent": patch
---

fix(test): wait for a complete owned browser debug-port marker

Avoid treating a partially written Chrome or Firefox fixture marker as readiness. The production browser behavior and defaults are unchanged.
