---
"@lazysh/client": minor
---

feat(approvals): open the verified terminal from an approval request

Each request on the Agents board has an Open terminal button. It revalidates the request, then opens the terminal only when its pane and server match a connected session, and otherwise says why it is disabled or that nothing was opened. It never decides the request.
