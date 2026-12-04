---
"@lazysh/agent": minor
---

feat(companion): explicitly install a managed copy of the running version

The `update --ensure-managed` option installs the verified selected release when the running companion has that version but no managed copy exists. Ordinary updates keep their existing behavior.
