---
"@lazysh/client": patch
---

fix(test): pin the local Zellij fixture and host actions to the same CLI

Verify the adopted local host uses the same Zellij version as the owned display before running the existing tab-switch acceptance. Production login PATH behavior is unchanged.
