---
"@lazysh/client": patch
---

fix(notifications): say in the system notification whether a turn failed or waits for you

A system notification raised from a host's event journal showed only the agent and project, so a failed turn, an approval and a question looked the same. It now names the reason before the project. A plain attention report is unchanged.
