---
"@lazysh/agent": minor
---

feat(approvals): allow or deny Cline CLI tool approvals from the Agents board

Opt-in: run `lazysh-agent cline-approvals` on the host with Cline's hub running (`cline hub start`). The prompt stays
answerable in the terminal, and the first answer wins. Verified with Cline CLI 3.0.77 on Linux. No defaults changed.
