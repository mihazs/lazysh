---
"@lazysh/client": minor
---

feat(companion): set up a new host's agent hooks and lazysh skills with one Always

On a host without the companion, the **Set up this host** card now has one box, ticked by default, for the hooks of every
agent found there, so **Always** installs the companion, the browser shim and those hooks together. Claude Code and
Codex also get the `lazysh-host-setup` and `lazysh-agent-reporting` skills with their hooks, and removing lazysh from the
host removes them. Untick the box to choose agent by agent. Hosts need the updated companion for the skills.
