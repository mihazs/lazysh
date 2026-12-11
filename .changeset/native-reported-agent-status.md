---
"@lazysh/client": patch
---

fix(agents): refresh Agent activity reports without switching to Terminal

The selected report shows its last reported state and can be refreshed from Activity. Refresh retrieves the same host's report; it doesn't imply live process state or open the Terminal.
