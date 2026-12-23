---
"@lazysh/client": patch
---

fix(hooks): use the Hooks panel on Windows hosts over SSH

Discovery, Inspect, Install and Remove were refused on a Windows SSH host with "Hook setup requires an identified Unix SSH shell", and drive-letter profile folders were rejected.
