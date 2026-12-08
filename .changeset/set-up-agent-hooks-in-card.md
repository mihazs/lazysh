---
"@lazysh/client": minor
---

feat(companion): choose the hooks of detected agents in the Set up this host card

When lazysh finds an agent with a profile folder on the host (Claude Code, Codex, Droid, Gemini CLI, Cursor CLI, OpenCode, Cline and the other agents with managed setup), the Set up this host card lists a ticked box for its lifecycle hooks, and Always installs the ticked ones with the companion and the browser shim, each against the plan the companion reports. An agent that already has hooks of its own is shown and left as it is, and a profile folder is never created. Hooks are written only after you tick and answer: with Always remembered for a host, a new agent is offered in a Set up agent hooks card instead of being set up silently, and so is a host whose companion was only just installed. Kimi and Aider keep their manual cards under Agents settings.
