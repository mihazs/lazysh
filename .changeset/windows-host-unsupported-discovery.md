---
"@lazysh/client": patch
---

feat(ssh): report a Windows SSH host as unsupported for port discovery and repository review

Port discovery and repository review on a host whose login shell is PowerShell or cmd now report `unsupported_host_shell` instead of a shell parser error, the same result multiplexer discovery already gives.
