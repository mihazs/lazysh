---
"@lazysh/client": patch
---

fix(windows): show a Windows host's command errors as plain text, without PowerShell CLIXML

A missing companion on a Windows SSH host now reads `lazysh-agent: command not found` instead of
the `#< CLIXML` stream with its "Preparing modules for first use" records.
