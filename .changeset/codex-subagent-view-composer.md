---
"@lazysh/client": patch
---

fix(agents): keep Codex's sub-agent view out of your message box in the Agent view

While Codex showed one of its sub-agents in the terminal, the Agent view took "Viewing sub-agent — direct input is disabled" into the message box as your draft. It now says that Codex is showing a sub-agent, keeps your draft, hides Stop, and sends nothing until Codex shows the main agent again.
