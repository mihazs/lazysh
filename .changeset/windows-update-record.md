---
"@lazysh/agent": patch
---

fix(companion): keep the update result when Windows briefly holds the state file open

A Windows host could lose the outcome of a companion update when another program had the state file open at the moment it was rewritten. The update then stayed reported as running, and later as uncertain. The write now waits up to about a second for the file to be released.
