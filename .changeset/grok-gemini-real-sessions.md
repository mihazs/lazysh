---
"@lazysh/client": patch
---

fix(agents): read real Grok Build sessions and hide Gemini CLI's injected context

The Agent view could not open a Grok Build 1.0.116 conversation, because the session file records every hook run. A Gemini CLI conversation no longer starts with the context the CLI injects, and tool output loses its `<untrusted_context>` wrapper. Update the companion on the host to get this.
