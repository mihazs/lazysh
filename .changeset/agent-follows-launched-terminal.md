---
"@lazysh/client": minor
---

feat(agents): the Agent view follows the agent that New agent starts in a session with no multiplexer

The new terminal now runs the agent under a random `LAZYSH_TERMINAL` identifier, shown in the reviewed command. The companion's hook reports it, and the Agent view of that terminal opens the conversation of the one report that names it, with no manual pick. A host whose companion predates the identity keeps the picker.
