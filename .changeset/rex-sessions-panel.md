---
"@lazysh/client": minor
---

feat(rex): list and attach Rex terminals from Sessions on an SSH host (experimental)

On an SSH session, Sessions has a new "Rex (experimental)" section that lists the terminals of a running
Rex server and opens the chosen one in its own tab; reconnect and restore return to that same terminal.
It needs the host companion's `rex` command on a Linux or macOS host. There is no agent input, history or
multiplexer gesture for Rex, and the app has not been tested against a real Rex server. No default changes.
